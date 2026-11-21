import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  erc20Abi,
  http,
  keccak256,
  maxUint160,
  maxUint256,
  pad,
  parseAbi,
  toHex,
  type Address,
  type Hash,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { isSkip } from "@staq/core";
import { TOKENS, UNISWAP_V4 } from "./addresses.ts";
import { BaseAdapter } from "./index.ts";
import {
  allowanceCovers,
  encodeIndexBuy,
  minimumIndexOut,
  quoteIndexBuy,
  readBuyAllowance,
  readIndexBuyPool,
} from "./indexRouter.ts";

const FORK_RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8547";
const UPSTREAM_RPC = process.env.BASE_RPC_PRIMARY ?? "https://mainnet.base.org";
const INDEX = (process.argv[2] ?? "0x4A2F6e708868d503fd6401c24Dd13Bb44136591f") as Address;
const SPEND = BigInt(process.argv[3] ?? "5000000");
const RESERVE: Address = "0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe";
const ANVIL_ACCOUNT_2 = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const USDC_BALANCE_SLOT = 9n;
const USDC = TOKENS.USDC.address;

const transport = http(FORK_RPC, { timeout: 120_000 });
const chain = createPublicClient({ chain: base, transport });
const wallet = createWalletClient({ chain: base, transport, account: ANVIL_ACCOUNT_2 });
const anvil = createTestClient({ chain: base, transport, mode: "anvil" });

const results: string[] = [];
let failed = false;
function check(label: string, ok: boolean, detail: string) {
  results.push(`${ok ? "ok  " : "FAIL"} ${label}: ${detail}`);
  if (!ok) failed = true;
}

const balanceOf = (token: Address, holder: Address) =>
  chain.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [holder] });
const nextBlockOneSecondLater = async () =>
  anvil.setNextBlockTimestamp({ timestamp: (await chain.getBlock()).timestamp + 1n });
const mined = (hash: Hash) => chain.waitForTransactionReceipt({ hash });

await anvil.reset({ jsonRpcUrl: UPSTREAM_RPC });
await anvil.setBalance({ address: ANVIL_ACCOUNT_2.address, value: 10n ** 18n });
await anvil.setStorageAt({
  address: USDC,
  index: keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [ANVIL_ACCOUNT_2.address, USDC_BALANCE_SLOT])),
  value: pad(toHex(SPEND * 10n)),
});

const pool = await readIndexBuyPool(chain, INDEX);
if (isSkip(pool)) throw new Error(`no buy pool: ${pool.detail}`);
const quote = await quoteIndexBuy(chain, pool, SPEND);
if (isSkip(quote)) throw new Error(`quote refused: ${quote.detail}`);
const now = Number((await chain.getBlock()).timestamp);

const unapproved = await readBuyAllowance(chain, ANVIL_ACCOUNT_2.address);
check("a fresh wallet cannot pay for a buy", !isSkip(unapproved) && !allowanceCovers(unapproved, SPEND, now), "no Permit2 allowances");

await nextBlockOneSecondLater();
await mined(await wallet.writeContract({ address: USDC, abi: erc20Abi, functionName: "approve", args: [UNISWAP_V4.permit2, maxUint256] }));
await nextBlockOneSecondLater();
await mined(
  await wallet.writeContract({
    address: UNISWAP_V4.permit2,
    abi: parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]),
    functionName: "approve",
    args: [USDC, UNISWAP_V4.universalRouter, maxUint160, now + 86_400],
  })
);
const approved = await readBuyAllowance(chain, ANVIL_ACCOUNT_2.address);
check("after the two approvals the wallet can pay", !isSkip(approved) && allowanceCovers(approved, SPEND, now), "USDC→Permit2, Permit2→router");

const minAmountOut = minimumIndexOut(quote.amountOut);
const block = await chain.getBlock();
const buy = encodeIndexBuy({ pool, amountIn: SPEND, minAmountOut, recipient: RESERVE, deadline: block.timestamp + 600n });
const usdcBefore = await balanceOf(USDC, ANVIL_ACCOUNT_2.address);

await nextBlockOneSecondLater();
const hash = await wallet.sendTransaction({ to: buy.to, data: buy.data, value: buy.value, gas: quote.gasLimit });
const receipt = await mined(hash);
const spent = usdcBefore - (await balanceOf(USDC, ANVIL_ACCOUNT_2.address));
const intoReserve = await balanceOf(INDEX, RESERVE);
const intoWallet = await balanceOf(INDEX, ANVIL_ACCOUNT_2.address);

check("the buy succeeds within the quote's gas limit", receipt.status === "success", `used ${receipt.gasUsed} of ${quote.gasLimit}`);
check("it spends exactly the asked USDC", spent === SPEND, `${spent} of ${SPEND}`);
check("the index lands in the reserve", intoReserve >= minAmountOut, `${intoReserve}, quoted ${quote.amountOut}, minimum ${minAmountOut}`);
check("none lands in the wallet", intoWallet === 0n, `${intoWallet}`);

const adapter = new BaseAdapter({ rpcUrls: [FORK_RPC], staqAddresses: [RESERVE], indexTokens: [INDEX] });
const verdict = await adapter.verifySourceTx(ANVIL_ACCOUNT_2.address, hash);
check("the loop guard calls it STAQ's own move", isSkip(verdict) && verdict.reason === "staq_tx", isSkip(verdict) ? verdict.reason : "treated as a trade");

console.log(results.join("\n"));
process.exit(failed ? 1 : 0);
