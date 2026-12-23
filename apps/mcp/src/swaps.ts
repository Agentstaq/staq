import type { Address } from "viem";
import { formatTokenAmount, isSkip, parseTokenAmount, type Rule } from "@staq/core";
import {
  MAX_SWAP_USDC,
  MIN_SWAP_USDC,
  SWAP_TOKENS,
  type Amount,
  type RefusalReason,
  type SaveChoice,
  type SwapCall,
  type SwapPlan,
  type SwapRefusal,
  type TokenSymbol,
} from "@staq/swap";
import type { StoredRule } from "./api.ts";
import type { Call } from "./calls.ts";
import type { Chain, Received } from "./chain.ts";
import { sendChecked } from "./checkedSend.ts";
import { dollarsToMicros, percentText, percentToBps, roundedUsd, usd } from "./money.ts";
import { ask, done, refused, type Reply } from "./reply.ts";

export interface SwapInput {
  readonly wallet: Address;
  readonly from: TokenSymbol;
  readonly to: TokenSymbol;
  readonly amount?: string | undefined;
  readonly amountUsd?: number | undefined;
  readonly savePercent?: number | undefined;
  readonly keepInSavings?: boolean | undefined;
  readonly atLeast?: string | undefined;
  readonly userAgreed?: boolean | undefined;
}

export const STOCKS_FEES =
  "The index charges 1% each time it is bought or sold: 0.4% to Bankr, 0.3% to STAQ and 0.3% to the index's holders.";
const STOCKS_RISK =
  "Stocks can fall. The stock tokens' issuers can restrict or pause transfers, and it can only be traded while fresh stock prices are available.";

const REFUSALS: Readonly<Record<RefusalReason, string>> = {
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

const PURPOSES: Readonly<Record<SwapCall["purpose"], (plan: SwapPlan) => string>> = {
  allow_exchange: (plan) => `let the exchange take ${amountText(plan.from, plan.amountIn)} for this swap`,
  allow_router: () => "limit that permission to Uniswap's router",
  allow_opening: () => "allow $0.000001 to open the savings account",
  open_savings: () => "open the savings account (moves $0.000001 into it)",
  swap: (plan) => `swap ${amountText(plan.from, plan.amountIn)} for ${plan.to}${plan.saved > 0n ? " and save the slice" : ""}`,
};

export async function swapReply(
  chain: Chain,
  storedRule: (wallet: Address) => Promise<StoredRule | undefined>,
  input: SwapInput
): Promise<Reply> {
  const amount = chosenAmount(input);
  if (typeof amount === "string" && amount !== "all") return refused(amount);
  const atLeast = input.atLeast === undefined ? undefined : parseTokenAmount(input.atLeast, SWAP_TOKENS[input.to].decimals);
  if (input.atLeast !== undefined && atLeast === undefined) return refused("atLeast must be the exact number from the quote.");
  const stored = await storedRule(input.wallet).catch(() => undefined);
  const saving = chosenSaving(input, stored?.rule);
  if (typeof saving === "string") return refused(saving);

  const agreed = input.userAgreed === true && atLeast !== undefined;
  const plan = await chain.planSwap({
    wallet: input.wallet,
    from: input.from,
    to: input.to,
    amount: amount as Amount,
    saving,
    keepInSavings: input.keepInSavings,
    atLeast: agreed ? atLeast : undefined,
  });
  if (plan.kind === "refused") {
    if (plan.reason !== "price_moved") return refused(whyRefused(plan));
    return swapReply(chain, storedRule, { ...input, atLeast: undefined, userAgreed: false }).then((again) => ({
      ...again,
      say: `The price moved, so here is a fresh quote. ${again.say}`,
    }));
  }
  if (!agreed) return quoteReply(input, plan, saving, stored);

  const account = await chain.account(input.wallet);
  const calls: Call[] = plan.calls.map((call) => ({
    to: call.to,
    data: call.data,
    value: call.value,
    what: PURPOSES[call.purpose](plan),
  }));
  return sendChecked(chain, `${describe(plan)} This quote is good for 20 minutes.`, account, calls, {
    tool: "staq_submit",
    arguments: { wallet: input.wallet },
    fillIn: "txHashes",
  });
}

const whyRefused = (refusal: SwapRefusal): string => REFUSALS[refusal.reason];

function quoteReply(
  input: SwapInput,
  plan: SwapPlan,
  saving: SaveChoice | undefined,
  stored: StoredRule | undefined
): Reply {
  const savePercent = input.savePercent ?? percentOf(saving);
  const say = [
    describe(plan),
    ...(plan.from === "DOZEN" || plan.to === "DOZEN" ? [STOCKS_FEES, STOCKS_RISK] : []),
    ...(plan.opensSavings ? ["This also opens the savings account."] : []),
    ...(plan.saved === 0n && !plan.keptInSavings && stored === undefined && input.savePercent === undefined
      ? ["Nothing is saved from this swap. To save a slice of it, set savePercent to what the user chooses."]
      : []),
  ].join(" ");
  return {
    ...ask(say, "Shall I make this swap?", {
      tool: "staq_swap",
      arguments: {
        wallet: input.wallet,
        from: plan.from,
        to: plan.to,
        amount: exact(plan.from, plan.amountIn),
        ...(savePercent === undefined ? {} : { savePercent }),
        ...(plan.keptInSavings ? { keepInSavings: true } : {}),
        atLeast: exact(plan.to, plan.minimumOut),
        userAgreed: true,
      },
    }),
    details: {
      pays: `${exact(plan.from, plan.amountIn)} ${plan.from}`,
      expected: `${exact(plan.to, plan.expectedOut)} ${plan.to}`,
      atLeast: `${exact(plan.to, plan.minimumOut)} ${plan.to}`,
      staqFeeUsdc: exact("USDC", plan.fee),
      savedUsdc: exact("USDC", plan.saved),
      transactions: plan.calls.length,
    },
  };
}

function describe(plan: SwapPlan): string {
  const where = plan.keptInSavings ? "into the user's savings" : "to the user's wallet";
  const cost = [
    ...(plan.fee > 0n ? [`${usd(plan.fee)} is STAQ's 0.5% swap fee`] : []),
    ...(plan.saved > 0n ? [`${usd(plan.saved)} goes into the user's savings`] : []),
  ];
  return `Swap ${amountText(plan.from, plan.amountIn)} for about ${amountText(plan.to, plan.expectedOut)}, and never less than ${amountText(plan.to, plan.minimumOut)}, ${where}.${cost.length === 0 ? "" : ` Out of it, ${cost.join(" and ")}.`}`;
}

function chosenAmount(input: SwapInput): Amount | string {
  if ((input.amount === undefined) === (input.amountUsd === undefined)) {
    return "Give either amount, in the token being sold, or amountUsd.";
  }
  if (input.amountUsd !== undefined) {
    const micros = dollarsToMicros(input.amountUsd);
    return micros === undefined ? "That dollar amount isn't valid." : { usd: micros };
  }
  if (input.amount === "all") return "all";
  const units = parseTokenAmount(input.amount ?? "", SWAP_TOKENS[input.from].decimals);
  return units === undefined ? 'amount must be a plain number such as "0.05", or "all".' : { units };
}

function chosenSaving(input: SwapInput, rule: Rule | undefined): SaveChoice | undefined | string {
  if (input.savePercent !== undefined) {
    const bps = percentToBps(input.savePercent);
    return bps === undefined ? "The percentage can have at most two decimals." : bps === 0n ? undefined : { bps };
  }
  const type = input.from === "USDC" ? "buy" : "sell";
  if (rule?.enabled !== true || !rule.types.includes(type) || input.keepInSavings) return undefined;
  return rule.mode === "percent" ? { bps: rule.rateBps } : { usdc: rule.fixedUsdMicros };
}

const percentOf = (saving: SaveChoice | undefined): number | undefined =>
  saving !== undefined && "bps" in saving ? Number(formatTokenAmount(saving.bps, 2)) : undefined;

const exact = (symbol: TokenSymbol, amount: bigint): string => formatTokenAmount(amount, SWAP_TOKENS[symbol].decimals);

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

export const receivedText = (received: Received): string[] =>
  (Object.entries(received) as [TokenSymbol, bigint][])
    .filter(([, amount]) => amount > 0n)
    .map(([symbol, amount]) => amountText(symbol, amount));

export async function stocksReply(chain: Chain, input: { wallet?: Address | undefined }): Promise<Reply> {
  const [stocks, account] = await Promise.all([
    chain.stocks(input.wallet),
    input.wallet === undefined ? undefined : chain.account(input.wallet),
  ]);
  if (isSkip(stocks)) return refused("The stock index can't be read right now. Try again in a few minutes.");
  const { composition } = stocks;
  const price = composition.sharePriceUsdMicros;
  const inSavings = account?.savings.others.find((token) => token.symbol === "DOZEN")?.amount ?? 0n;
  const total = stocks.inWallet + inSavings;
  const worth = price === undefined ? undefined : (total * price) / 10n ** 18n;
  const say = [
    `DOZEN is STAQ's index of ${composition.stocks.length} tokenized US stocks on Base.`,
    price === undefined ? "Some of its stocks have no fresh price right now." : `One share is worth about ${roundedUsd(price)}.`,
    stocks.canBuyNow ? "It can be traded right now." : "It can't be traded right now.",
    ...(input.wallet === undefined
      ? []
      : [
          total === 0n
            ? "This wallet holds none."
            : `This wallet has ${amountText("DOZEN", stocks.inWallet)} and its savings have ${amountText("DOZEN", inSavings)}${worth === undefined ? "" : `, about ${roundedUsd(worth)} together`}.`,
        ]),
    STOCKS_FEES,
    STOCKS_RISK,
  ].join(" ");
  return done(say, {
    canTradeNow: stocks.canBuyNow,
    ...(price === undefined ? {} : { sharePriceUsd: formatTokenAmount(price, 6) }),
    stocks: composition.stocks.map((stock) => ({
      symbol: stock.symbol ?? stock.token,
      weight: percentText(BigInt(stock.weightBps)),
    })),
  });
}
