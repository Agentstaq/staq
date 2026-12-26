import { formatTokenAmount, roundedUsd, usd } from "@staq/core";
import type { RefusalReason, SwapCall, SwapPlan } from "./plan.ts";
import { MAX_SWAP_USDC, MIN_SWAP_USDC, SWAP_TOKENS, type TokenSymbol } from "./tokens.ts";

export const STOCKS_FEES =
  "The index charges 1% each time it is bought or sold: 0.4% to Bankr, 0.3% to STAQ and 0.3% to the index's holders.";
export const STOCKS_RISK =
  "Stocks can fall. The stock tokens' issuers can restrict or pause transfers, and it can only be traded while fresh stock prices are available.";

export const REFUSALS: Readonly<Record<RefusalReason, string>> = {
  needs_usdc_side: "One side of the swap has to be USDC. To go from one token to another, sell to USDC first, then buy.",
  too_small: `That is too small. The smallest swap is ${usd(MIN_SWAP_USDC)}, and about $3 for DOZEN.`,
  too_big: `That is over the limit of ${roundedUsd(MAX_SWAP_USDC)} per swap.`,
  low_balance: "The wallet doesn't hold enough for that swap.",
  saving_too_big: "The saved slice can be at most half of the swap.",
  only_stocks_in_savings: "Only DOZEN can be bought straight into savings.",
  no_reference_price: "There is no fresh independent price to check this swap against, so STAQ won't build it. Try again in a few minutes.",
  stocks_price_stale:
    "DOZEN can't be traded right now, because at least one of its stocks has no fresh price. This is common, even while the US market is open. Try again later.",
  no_route: "No pool can fill that swap right now.",
  bad_price: "The best price available is more than 3% worse than the independent price, so STAQ won't build this swap. Try a smaller amount.",
  price_moved: "The price moved.",
};

export const PURPOSES: Readonly<Record<SwapCall["purpose"], (plan: SwapPlan) => string>> = {
  allow_exchange: (plan) => `let the exchange take ${amountText(plan.from, plan.amountIn)} for this swap`,
  allow_router: () => "limit that permission to Uniswap's router",
  allow_opening: () => "allow $0.000001 to open the savings account",
  open_savings: () => "open the savings account (moves $0.000001 into it)",
  swap: (plan) => `swap ${amountText(plan.from, plan.amountIn)} for ${plan.to}${plan.saved > 0n ? " and save the slice" : ""}`,
};

export const exact = (symbol: TokenSymbol, amount: bigint): string => formatTokenAmount(amount, SWAP_TOKENS[symbol].decimals);

const SHOWN_DIGITS = 6;

export function amountText(symbol: TokenSymbol, amount: bigint): string {
  if (symbol === "USDC") return `${usd(amount)} of USDC`;
  const text = exact(symbol, amount);
  const [whole = "0", fraction = ""] = text.split(".");
  if (whole.length >= SHOWN_DIGITS || fraction === "") return `${whole} ${symbol}`;
  const leadingZeros = whole === "0" ? (/^0*/.exec(fraction)?.[0].length ?? 0) : 0;
  const kept = fraction.slice(0, leadingZeros + SHOWN_DIGITS - (whole === "0" ? 0 : whole.length)).replace(/0+$/, "");
  return `${kept === "" ? whole : `${whole}.${kept}`} ${symbol}`;
}
