import type { Address } from "viem";
import { formatTokenAmount, isSkip, parseTokenAmount, type Rule, roundedUsd, usd } from "@staq/core";
import {
  PURPOSES,
  REFUSALS,
  STOCKS_FEES,
  STOCKS_RISK,
  SWAP_TOKENS,
  amountText,
  exact,
  type Amount,
  type SaveChoice,
  type SwapPlan,
  type SwapRefusal,
  type TokenSymbol,
} from "@staq/swap";
import type { StoredRule } from "./api.ts";
import type { Call } from "./calls.ts";
import type { Chain, Received } from "./chain.ts";
import { sendChecked } from "./checkedSend.ts";
import { dollarsToMicros, percentText, percentToBps } from "./money.ts";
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
