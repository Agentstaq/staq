import { parseAbi, type Address, type PublicClient } from "viem";
import { BANKR_INDEX, FEEDS } from "@staq/chains";
import { BPS_DENOMINATOR } from "@staq/core";
import { ETH_REFERENCE, REFERENCES, STOCKS_INDEX, SWAP_TOKENS, type Reference, type TradedSymbol } from "./tokens.ts";

export type SwapClient = Pick<PublicClient, "readContract" | "multicall" | "getCode" | "getBalance">;

const feedAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);
const poolAbi = parseAbi([
  "function observe(uint32[] secondsAgos) view returns (int56[] tickCumulatives, uint160[] secondsPerLiquidity)",
]);
const lensAbi = parseAbi([
  "function navUsdE18(address vault) view returns (uint256 nav, uint256 circulating, uint256 navPerShareE18, bool complete)",
]);

const FEED_TO_E18 = 10n ** 10n;
const SEQUENCER_GRACE_SECONDS = 3_600n;
const TICK_BASE = 1.0001;
const E18 = 10n ** 18n;

export async function referencePrice(
  client: SwapClient,
  symbol: TradedSymbol,
  nowSeconds: bigint
): Promise<bigint | undefined> {
  if (symbol === "DOZEN") return stocksPrice(client);
  if (!(await sequencerIsUp(client, nowSeconds))) return undefined;
  return priceFrom(client, REFERENCES[symbol], nowSeconds);
}

async function priceFrom(client: SwapClient, reference: Reference, nowSeconds: bigint): Promise<bigint | undefined> {
  if (reference.kind === "feed") return feedPrice(client, reference.feed, reference.maxAgeSeconds, nowSeconds);
  const [tokensPerEthTick, ethPrice] = await Promise.all([
    averageTick(client, reference.pool, reference.seconds),
    feedPrice(client, ETH_REFERENCE.feed, ETH_REFERENCE.maxAgeSeconds, nowSeconds),
  ]);
  if (tokensPerEthTick === undefined || ethPrice === undefined) return undefined;
  return priceAtTick(ethPrice, tokensPerEthTick);
}

export function priceAtTick(ethPriceE18: bigint, tokenToEthTick: number): bigint {
  const ethPerTokenE18 = BigInt(Math.floor(TICK_BASE ** tokenToEthTick * 1e18));
  return (ethPriceE18 * ethPerTokenE18) / E18;
}

async function averageTick(client: SwapClient, pool: Address, seconds: number): Promise<number | undefined> {
  const [cumulative] = await client.readContract({
    address: pool,
    abi: poolAbi,
    functionName: "observe",
    args: [[seconds, 0]],
  });
  const [before, after] = cumulative;
  return before === undefined || after === undefined ? undefined : Number(after - before) / seconds;
}

async function feedPrice(
  client: SwapClient,
  feed: Address,
  maxAgeSeconds: bigint,
  nowSeconds: bigint
): Promise<bigint | undefined> {
  const [, answer, , updatedAt] = await client.readContract({ address: feed, abi: feedAbi, functionName: "latestRoundData" });
  const age = nowSeconds - updatedAt;
  return answer <= 0n || age > maxAgeSeconds ? undefined : answer * FEED_TO_E18;
}

async function sequencerIsUp(client: SwapClient, nowSeconds: bigint): Promise<boolean> {
  const [, answer, startedAt] = await client.readContract({
    address: FEEDS.sequencerUptime,
    abi: feedAbi,
    functionName: "latestRoundData",
  });
  return answer === 0n && nowSeconds - startedAt >= SEQUENCER_GRACE_SECONDS;
}

async function stocksPrice(client: SwapClient): Promise<bigint | undefined> {
  const [, , navPerShareE18, complete] = await client.readContract({
    address: BANKR_INDEX.lens,
    abi: lensAbi,
    functionName: "navUsdE18",
    args: [STOCKS_INDEX],
  });
  return complete && navPerShareE18 > 0n ? navPerShareE18 : undefined;
}

const USDC_TO_E18 = 10n ** 12n;

export function usdcValue(symbol: TradedSymbol, amount: bigint, priceE18: bigint): bigint {
  return (amount * priceE18) / 10n ** BigInt(SWAP_TOKENS[symbol].decimals) / USDC_TO_E18;
}

export function tokensFor(symbol: TradedSymbol, usdc: bigint, priceE18: bigint): bigint {
  return (usdc * USDC_TO_E18 * 10n ** BigInt(SWAP_TOKENS[symbol].decimals)) / priceE18;
}

export function lossBps(given: bigint, received: bigint): bigint {
  return received >= given ? 0n : ((given - received) * BPS_DENOMINATOR) / given;
}
