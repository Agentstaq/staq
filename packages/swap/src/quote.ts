import { parseAbi, getAddress } from "viem";
import { quoteIndexBuy, readStaqIndexPool, type IndexBuyPool } from "@staq/chains";
import { isSkip } from "@staq/core";
import type { SwapClient } from "./price.ts";
import { pathOf, reversed, type Leg } from "./router.ts";
import { ROUTES_FROM_USDC, STOCKS_INDEX, STOCKS_INDEX_SALT, USDC, type TradedSymbol } from "./tokens.ts";

const QUOTER = getAddress("0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a");
const quoterAbi = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPrices, uint32[] ticksCrossed, uint256 gasEstimate)",
]);

export interface Quoted {
  readonly leg: Leg;
  readonly amountOut: bigint;
}

export async function bestQuote(
  client: SwapClient,
  token: TradedSymbol,
  side: "buy" | "sell",
  amountIn: bigint
): Promise<Quoted | string> {
  return token === "DOZEN" ? stocksQuote(client, side, amountIn) : poolsQuote(client, token, side, amountIn);
}

async function poolsQuote(
  client: SwapClient,
  token: Exclude<TradedSymbol, "DOZEN">,
  side: "buy" | "sell",
  amountIn: bigint
): Promise<Quoted | string> {
  const routes = ROUTES_FROM_USDC[token];
  const answers = await client.multicall({
    allowFailure: true,
    contracts: routes.map((hops) => {
      const way = side === "buy" ? { from: USDC, hops } : reversed(USDC, hops);
      return {
        address: QUOTER,
        abi: quoterAbi,
        functionName: "quoteExactInput" as const,
        args: [pathOf(way.from, way.hops), amountIn] as const,
      };
    }),
  });
  let best: Quoted | undefined;
  answers.forEach((answer, index) => {
    const hops = routes[index];
    if (answer.status !== "success" || hops === undefined) return;
    const [amountOut] = answer.result;
    if (amountOut > (best?.amountOut ?? 0n)) best = { leg: { kind: "pools", hopsFromUsdc: hops }, amountOut };
  });
  return best ?? "no pool can fill it";
}

async function stocksQuote(client: SwapClient, side: "buy" | "sell", amountIn: bigint): Promise<Quoted | string> {
  const pool = await readStaqIndexPool(client, STOCKS_INDEX, STOCKS_INDEX_SALT);
  if (isSkip(pool)) return pool.detail ?? "the index could not be checked";
  const way: IndexBuyPool = side === "buy" ? pool : { ...pool, zeroForOne: !pool.zeroForOne };
  const quote = await quoteIndexBuy(client, way, amountIn);
  if (isSkip(quote)) return quote.detail ?? "the index gave no price";
  return quote.amountOut === 0n ? "the index gave no price" : { leg: { kind: "stocks", pool }, amountOut: quote.amountOut };
}
