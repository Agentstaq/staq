import { strict as assert } from "node:assert";
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  erc20Abi,
  formatUnits,
  http,
  keccak256,
  toHex,
  type Address,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import {
  FEE_RECIPIENT,
  ROUTER,
  SWAP_TOKENS,
  USDC,
  WETH,
  planSwap,
  type SwapPlan,
  type SwapRequest,
  type TokenSymbol,
} from "./index.ts";

const RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8545";
const STOCKS_ONLY = process.env.STOCKS_ONLY === "1";
const USDC_BALANCE_SLOT = 9n;
const client = createPublicClient({ chain: base, transport: http(RPC, { timeout: 90_000 }) });
const anvil = (method: string, params: unknown[]) => client.request({ method, params } as never);
const dollars = (amount: number) => BigInt(Math.round(amount * 1e6));

const holds = (token: TokenSymbol, holder: Address): Promise<bigint> =>
  token === "ETH"
    ? client.getBalance({ address: holder })
    : client.readContract({ address: SWAP_TOKENS[token].address, abi: erc20Abi, functionName: "balanceOf", args: [holder] });

async function newWallet(usdc: bigint) {
  const account = privateKeyToAccount(generatePrivateKey());
  await anvil("anvil_setBalance", [account.address, toHex(10n ** 18n)]);
  const slot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [account.address, USDC_BALANCE_SLOT]));
  await anvil("anvil_setStorageAt", [USDC, slot, toHex(usdc, { size: 32 })]);
  const wallet = createWalletClient({ account, chain: base, transport: http(RPC, { timeout: 90_000 }) });
  return {
    address: account.address,
    async plan(request: Omit<SwapRequest, "wallet" | "nowSeconds">): Promise<SwapPlan> {
      const { timestamp } = await client.getBlock();
      const plan = await planSwap(client, { ...request, wallet: account.address, nowSeconds: timestamp });
      assert.equal(plan.kind, "swap", plan.kind === "refused" ? `${plan.reason} ${plan.detail}` : "");
      return plan as SwapPlan;
    },
    async send(plan: SwapPlan): Promise<{ swapGas: bigint; allGas: bigint; ethFee: bigint }> {
      let allGas = 0n;
      let swapGas = 0n;
      let ethFee = 0n;
      for (const call of plan.calls) {
        const hash = await wallet.sendTransaction({ to: call.to, data: call.data, value: call.value, gas: 12_000_000n });
        const receipt = await client.waitForTransactionReceipt({ hash });
        assert.equal(receipt.status, "success", call.purpose);
        const l1Fee = (receipt as { l1Fee?: bigint | null }).l1Fee ?? 0n;
        allGas += receipt.gasUsed;
        ethFee += receipt.gasUsed * receipt.effectiveGasPrice + l1Fee;
        if (call.purpose === "swap") swapGas = receipt.gasUsed;
      }
      return { swapGas, allGas, ethFee };
    },
  };
}

async function snapshot(wallet: Address, plan: SwapPlan) {
  const [from, to, fees, saved, savedShares] = await Promise.all([
    holds(plan.from, wallet),
    holds(plan.to, wallet),
    holds("USDC", FEE_RECIPIENT),
    holds("USDC", plan.reserve),
    holds("DOZEN", plan.reserve),
  ]);
  return { from, to, fees, saved, savedShares };
}

async function runAndCheck(who: Awaited<ReturnType<typeof newWallet>>, request: Omit<SwapRequest, "wallet" | "nowSeconds">) {
  const plan = await who.plan(request);
  const before = await snapshot(who.address, plan);
  const { swapGas, allGas, ethFee } = await who.send(plan);
  const after = await snapshot(who.address, plan);
  const opening = plan.opensSavings ? 1n : 0n;

  const spent = before.from - after.from - (plan.from === "ETH" ? ethFee : 0n) - (plan.from === "USDC" ? opening : 0n);
  assert.equal(spent, plan.amountIn, "the wallet spends exactly what was agreed");
  const received = after.to - before.to + (plan.to === "ETH" ? ethFee : 0n) + (plan.to === "USDC" ? opening : 0n);
  if (plan.keptInSavings) {
    assert.equal(received, 0n);
    assert.ok(after.savedShares - before.savedShares >= plan.minimumOut);
  } else {
    assert.ok(received >= plan.minimumOut, `${received} < ${plan.minimumOut}`);
    assert.equal(received, plan.expectedOut, "a quote on an unchanged pool is exact");
  }
  assert.equal(after.fees - before.fees, plan.fee, "STAQ's wallet gets exactly the fee shown");
  assert.equal(after.saved - before.saved, plan.saved + opening, "the savings account gets exactly the slice shown");
  const stranded = await Promise.all([USDC, WETH].map((address) =>
    client.readContract({ address, abi: erc20Abi, functionName: "balanceOf", args: [ROUTER] })
  ));
  assert.deepEqual(stranded, [0n, 0n], "nothing is left in the router");
  console.log(
    `ok   ${plan.from}->${plan.to} in ${formatUnits(plan.amountIn, SWAP_TOKENS[plan.from].decimals)} out ${formatUnits(plan.expectedOut, SWAP_TOKENS[plan.to].decimals)} fee ${formatUnits(plan.fee, 6)} saved ${formatUnits(plan.saved, 6)} gap ${plan.priceGapBps}bps calls ${plan.calls.length} gas ${swapGas}/${allGas}`
  );
  return plan;
}

const trader = await newWallet(dollars(5_000));
if (STOCKS_ONLY) {
  await runAndCheck(trader, { from: "USDC", to: "DOZEN", amount: { usd: dollars(20) } });
  await runAndCheck(trader, { from: "USDC", to: "DOZEN", amount: { usd: dollars(20) }, saving: { bps: 1_000n } });
  await runAndCheck(trader, { from: "USDC", to: "DOZEN", amount: { usd: dollars(20) }, keepInSavings: true });
  await runAndCheck(trader, { from: "DOZEN", to: "USDC", amount: "all", saving: { bps: 1_000n } });
} else {
  const first = await runAndCheck(trader, { from: "USDC", to: "ETH", amount: { usd: dollars(100) }, saving: { bps: 1_000n } });
  assert.deepEqual(first.calls.map((call) => call.purpose), ["allow_exchange", "allow_router", "allow_opening", "open_savings", "swap"]);

  for (const token of ["cbBTC", "AERO", "VIRTUAL", "BNKR"] as const) {
    await runAndCheck(trader, { from: "USDC", to: token, amount: { usd: dollars(200) }, saving: { usdc: dollars(3) } });
    await runAndCheck(trader, { from: token, to: "USDC", amount: { usd: dollars(50) }, saving: { bps: 1_000n } });
    await runAndCheck(trader, { from: token, to: "USDC", amount: "all", saving: { usdc: dollars(1) } });
    assert.equal(await holds(token, trader.address), 0n);
  }
  await runAndCheck(trader, { from: "USDC", to: "ETH", amount: { usd: dollars(1_000) } });
  await runAndCheck(trader, { from: "ETH", to: "USDC", amount: { usd: dollars(300) }, saving: { bps: 2_000n } });
}
console.log("all swaps passed");
