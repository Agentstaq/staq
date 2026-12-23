import type { Address } from "viem";
import { formatTokenAmount, isSkip, parseTokenAmount, roundedUsd, usd } from "@staq/core";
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
  readonly saveUsd?: number | undefined;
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
  const agreed = input.userAgreed === true && atLeast !== undefined;
  const choice = await chosenSaving(input, () => storedRule(input.wallet));
  if (typeof choice === "string") return refused(choice);
  if (agreed && choice.from === "unread_rule") {
    return refused("The user's saving rule can't be read right now, so nothing was sent. Pass savePercent from the quote, or try again in a minute.");
  }
  const { saving } = choice;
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
  if (!agreed || (plan.saved === 0n && saving !== undefined)) return quoteReply(input, plan, choice);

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
  choice: Choice
): Reply {
  const say = [
    describe(plan),
    ...(plan.from === "DOZEN" || plan.to === "DOZEN" ? [STOCKS_FEES, STOCKS_RISK] : []),
    ...(plan.opensSavings ? ["This also opens the savings account."] : []),
    ...aboutTheSlice(plan, choice),
  ].join(" ");
  return {
    ...ask(say, "Shall I make this swap?", {
      tool: "staq_swap",
      arguments: {
        wallet: input.wallet,
        from: plan.from,
        to: plan.to,
        amount: exact(plan.from, plan.amountIn),
        ...agreedSaving(plan, choice.saving),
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

interface Choice {
  readonly saving: SaveChoice | undefined;
  readonly from: "user" | "rule" | "no_rule" | "unread_rule";
}

async function chosenSaving(input: SwapInput, readRule: () => Promise<StoredRule | undefined>): Promise<Choice | string> {
  if (input.savePercent !== undefined && input.saveUsd !== undefined) return "Give savePercent or saveUsd, not both.";
  if (input.savePercent !== undefined) {
    const bps = percentToBps(input.savePercent);
    if (bps === undefined) return "The percentage can have at most two decimals.";
    return { from: "user", saving: bps === 0n ? undefined : { bps } };
  }
  if (input.saveUsd !== undefined) {
    const usdc = dollarsToMicros(input.saveUsd);
    if (usdc === undefined || usdc < 0n) return "That dollar amount isn't valid.";
    return { from: "user", saving: usdc === 0n ? undefined : { usdc } };
  }
  if (input.keepInSavings) return { from: "user", saving: undefined };
  const stored = await readRule().catch(() => "unread" as const);
  if (stored === "unread") return { from: "unread_rule", saving: undefined };
  const rule = stored?.rule;
  const type = input.from === "USDC" ? "buy" : "sell";
  if (rule?.enabled !== true || !rule.types.includes(type)) return { from: stored === undefined ? "no_rule" : "rule", saving: undefined };
  return { from: "rule", saving: rule.mode === "percent" ? { bps: rule.rateBps } : { usdc: rule.fixedUsdMicros } };
}

function agreedSaving(plan: SwapPlan, saving: SaveChoice | undefined): { savePercent?: number; saveUsd?: number } {
  if (plan.keptInSavings && saving === undefined) return {};
  if (saving === undefined || plan.saved === 0n) return { savePercent: 0 };
  return "bps" in saving
    ? { savePercent: Number(formatTokenAmount(saving.bps, 2)) }
    : { saveUsd: Number(formatTokenAmount(saving.usdc, 6)) };
}

function aboutTheSlice(plan: SwapPlan, { from, saving }: Choice): string[] {
  if (plan.saved === 0n && saving !== undefined) {
    return ["Nothing is saved from this swap: opening the savings account needs a little USDC in the wallet first."];
  }
  if (from === "unread_rule") return ["The user's saving rule can't be read right now, so nothing is saved from this swap."];
  if (from === "no_rule") return ["Nothing is saved from this swap. To save a slice of it, set savePercent to what the user chooses."];
  if (saving !== undefined && "usdc" in saving && plan.saved < saving.usdc) {
    return [`That is less than the ${usd(saving.usdc)} asked for, because a swap can save at most half of itself.`];
  }
  return [];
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
