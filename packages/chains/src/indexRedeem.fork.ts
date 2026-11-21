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
import { readIndexHolding } from "./bankrIndex.ts";
import { createBaseClient } from "./client.ts";
import { encodeIndexRedeem, previewIndexRedeem, readRedeemOutcome } from "./indexRedeem.ts";
import { encodeIndexBuy, minimumIndexOut, quoteIndexBuy, readIndexBuyPool } from "./indexRouter.ts";
import { verifySourceTx } from "./verify.ts";

const FORK_RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8547";
const UPSTREAM_RPC = process.env.BASE_RPC_PRIMARY ?? "https://mainnet.base.org";
const INDEX = (process.argv[2] ?? "0x4A2F6e708868d503fd6401c24Dd13Bb44136591f") as Address;
const SPEND = BigInt(process.argv[3] ?? "5000000");
const ANVIL_ACCOUNT_2 = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const WALLET = ANVIL_ACCOUNT_2.address;
const USDC_BALANCE_SLOT = 9n;
const USDC = TOKENS.USDC.address;
const STRANGER_RESERVE: Address = "0x1111111111111111111111111111111111111111";

const transport = http(FORK_RPC, { timeout: 120_000 });
const chain = createPublicClient({ chain: base, transport });
const wallet = createWalletClient({ chain: base, transport, account: ANVIL_ACCOUNT_2 });
const anvil = createTestClient({ chain: base, transport, mode: "anvil" });
const guardClient = createBaseClient({ rpcUrls: [FORK_RPC], timeoutMs: 120_000 });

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
await anvil.setBalance({ address: WALLET, value: 10n ** 18n });
await anvil.setStorageAt({
  address: USDC,
  index: keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [WALLET, USDC_BALANCE_SLOT])),
  value: pad(toHex(SPEND * 10n)),
});

const pool = await readIndexBuyPool(chain, INDEX);
if (isSkip(pool)) throw new Error(`no buy pool: ${pool.detail}`);
const quote = await quoteIndexBuy(chain, pool, SPEND);
if (isSkip(quote)) throw new Error(`quote refused: ${quote.detail}`);
const now = Number((await chain.getBlock()).timestamp);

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

const block = await chain.getBlock();
const buy = encodeIndexBuy({
  pool,
  amountIn: SPEND,
  minAmountOut: minimumIndexOut(quote.amountOut),
  recipient: WALLET,
  deadline: block.timestamp + 600n,
});
await nextBlockOneSecondLater();
const bought = await mined(await wallet.sendTransaction({ to: buy.to, data: buy.data, value: buy.value, gas: quote.gasLimit }));
check("the wallet holds index shares, as after a claim", bought.status === "success", `buy ${bought.status}`);

const holding = await readIndexHolding(chain, INDEX, WALLET);
if (isSkip(holding)) throw new Error(`index balance unreadable: ${holding.detail}`);
const shares = holding.shares;
check("the wallet's shares are worth about what was spent", (holding.valueUsdMicros ?? 0n) > (SPEND * 9n) / 10n, `${shares} shares, ${holding.valueUsdMicros} usd-micros`);

const tooMany = await previewIndexRedeem(chain, INDEX, 10n ** 40n);
check("a preview of more shares than exist names the refusal", isSkip(tooMany) && (tooMany.detail ?? "").startsWith("SellExceedsSupply"), isSkip(tooMany) ? (tooMany.detail ?? "no detail") : "previewed");

const preview = await previewIndexRedeem(chain, INDEX, shares);
if (isSkip(preview)) throw new Error(`preview refused: ${preview.detail}`);
check("the preview lists every stock with its symbol", preview.length > 0 && preview.every((stock) => stock.symbol !== undefined), preview.map((stock) => `${stock.symbol}:${stock.amount}`).join(" "));

const before = await Promise.all(preview.map((stock) => balanceOf(stock.token, WALLET)));
const redeem = encodeIndexRedeem(INDEX, shares, WALLET);
await nextBlockOneSecondLater();
const receipt = await mined(await wallet.sendTransaction({ to: redeem.to, data: redeem.data, value: redeem.value }));
check("the redeem succeeds", receipt.status === "success", `gas ${receipt.gasUsed}`);

const after = await Promise.all(preview.map((stock) => balanceOf(stock.token, WALLET)));
const outcome = readRedeemOutcome(receipt.logs, INDEX, WALLET);
check("the receipt says what was redeemed", outcome !== undefined && outcome.shares === shares, `${outcome?.shares} shares`);

for (const [position, stock] of preview.entries()) {
  const arrived = after[position]! - before[position]!;
  const reported = outcome?.stocks.find((entry) => entry.token.toLowerCase() === stock.token.toLowerCase());
  check(
    `${stock.symbol} arrives in the wallet`,
    arrived > 0n && reported !== undefined && !reported.deferred && arrived === reported.amount && arrived >= stock.amount,
    `previewed ${stock.amount}, arrived ${arrived}, reported ${reported?.amount}${reported?.deferred ? " (deferred)" : ""}`
  );
}

const left = await balanceOf(INDEX, WALLET);
check("no index shares are left in the wallet", left === 0n, `${left}`);

const guarded = { staqAddresses: [STRANGER_RESERVE], indexTokens: [INDEX] };
const buyJudged = await verifySourceTx(guardClient, WALLET, bought.transactionHash, 8453, guarded);
check("the loop guard still treats a buy of the index into the wallet as the user's trade", !isSkip(buyJudged), isSkip(buyJudged) ? buyJudged.reason : "verified");
const redeemJudged = await verifySourceTx(guardClient, WALLET, receipt.transactionHash, 8453, guarded);
check("the loop guard treats the redeem as STAQ's own move", isSkip(redeemJudged) && redeemJudged.reason === "staq_tx", isSkip(redeemJudged) ? redeemJudged.reason : "verified as a trade");

console.log(results.join("\n"));
process.exit(failed ? 1 : 0);
