import { strict as assert } from "node:assert";
import { createPublicClient, encodeAbiParameters, erc20Abi, http, keccak256, toHex, type Address, type Hex } from "viem";
import { base } from "viem/chains";
import { SWAP_TOKENS, USDC, planSwap, type SwapClient, type SwapPlan, type SwapRequest } from "./index.ts";

const RPC = process.env.BASE_RPC ?? "https://base-rpc.publicnode.com";
const AT_BLOCK = BigInt(process.env.AT_BLOCK ?? "73816024");
const WALLET: Address = "0x00000000000000000000000000000000dea1beef";
const USDC_BALANCE_SLOT = 9n;
const DOZEN = SWAP_TOKENS.DOZEN.address;
const live = createPublicClient({ chain: base, transport: http(RPC, { retryCount: 4, timeout: 30_000 }) });
const { timestamp } = await live.getBlock({ blockNumber: AT_BLOCK });
const balances = { usdc: 1_000_000_000n, dozen: 10n ** 19n };

const then = {
  readContract: async (call: { address: Address; functionName: string; args?: readonly unknown[] }) => {
    if (call.functionName === "balanceOf" && call.args?.[0] === WALLET) {
      if (call.address === USDC) return balances.usdc;
      if (call.address === DOZEN) return balances.dozen;
    }
    return live.readContract({ ...call, blockNumber: AT_BLOCK } as never);
  },
  multicall: (call: object) => live.multicall({ ...call, blockNumber: AT_BLOCK } as never),
  getCode: (call: { address: Address }) => live.getCode({ ...call, blockNumber: AT_BLOCK }),
  getBalance: async () => 10n ** 18n,
} as unknown as SwapClient;

const usdcSlot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [WALLET, USDC_BALANCE_SLOT]));
const held = (token: Address, holder: Address) => ({ to: token, abi: erc20Abi, functionName: "balanceOf", args: [holder] }) as const;

async function simulate(name: string, before: readonly SwapPlan["calls"][number][], plan: SwapPlan, holder: Address) {
  const token = SWAP_TOKENS[plan.to].address;
  const simulated: unknown = await live.simulateCalls({
    account: WALLET,
    blockNumber: AT_BLOCK,
    stateOverrides: [
      { address: USDC, stateDiff: [{ slot: usdcSlot, value: toHex(balances.usdc, { size: 32 }) }] },
      { address: WALLET, balance: 10n ** 18n },
    ],
    calls: [
      ...before.map((call) => ({ to: call.to, data: call.data, value: call.value })),
      held(token, holder),
      ...plan.calls.map((call) => ({ to: call.to, data: call.data, value: call.value })),
      held(token, holder),
      held(USDC, plan.reserve),
    ] as never,
  });
  const reads = (simulated as { results: { status: string; error?: Error; result: bigint; gasUsed: bigint }[] }).results;
  const failed = reads.find((result) => result.status !== "success");
  assert.equal(failed, undefined, String(failed?.error?.message).slice(0, 600));
  const received = reads.at(-2)!.result - reads[before.length]!.result;
  assert.ok(received >= plan.minimumOut, `${received} < ${plan.minimumOut}`);
  assert.ok(reads.at(-1)!.result >= plan.saved);
  console.log(`ok   ${name}: in ${plan.amountIn} out ${received} expected ${plan.expectedOut} saved ${plan.saved} gap ${plan.priceGapBps}bps gas ${reads.at(-3)!.gasUsed}`);
}

const wanted = async (request: Omit<SwapRequest, "wallet" | "nowSeconds">): Promise<SwapPlan> => {
  const plan = await planSwap(then, { ...request, wallet: WALLET, nowSeconds: timestamp });
  assert.equal(plan.kind, "swap", plan.kind === "refused" ? `${plan.reason} ${plan.detail}` : "");
  return plan as SwapPlan;
};

const plain = await wanted({ from: "USDC", to: "DOZEN", amount: { usd: 20_000_000n } });
await simulate("buy $20 of DOZEN", [], plain, WALLET);
await simulate("buy with a slice saved", [], await wanted({ from: "USDC", to: "DOZEN", amount: { usd: 50_000_000n }, saving: { bps: 1_000n } }), WALLET);
const kept = await wanted({ from: "USDC", to: "DOZEN", amount: { usd: 20_000_000n }, keepInSavings: true });
await simulate("buy into savings", [], kept, kept.reserve);
await simulate("sell what was just bought", plain.calls, await wanted({ from: "DOZEN", to: "USDC", amount: { units: 5n * 10n ** 18n }, saving: { bps: 1_000n } }), WALLET);
const small = await planSwap(then, { wallet: WALLET, nowSeconds: timestamp, from: "USDC", to: "DOZEN", amount: { usd: 1_500_000n } });
assert.deepEqual([small.kind, small.kind === "refused" && small.reason], ["refused", "too_small"]);
console.log("all stocks swaps passed");
