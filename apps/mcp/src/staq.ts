import { bytesToHex, type Address, type Hash, type Hex } from "viem";
import { ALL_MORPHO, checkSave, evaluateRule, isRefusal, isSkip, requiresSecondConfirmation, splitOf, validateRule, type Rule, type Skip, type TxType, type UntrustedQuote, type UsdMicros, formatTokenAmount, roundedUsd, usd } from "@staq/core";
import { amountText, type TokenSymbol } from "@staq/swap";
import { ApiRefusal, type MissedSave, type StaqApi, type StoredRule } from "./api.ts";
import {
  OPENING_UNITS,
  commandRef,
  openSavings,
  save,
  setBudget,
  startEarning,
  stopEarning,
  withdrawAllUsdc,
  withdrawTokens,
  withdrawUsdc,
  type Call,
} from "./calls.ts";
import { NO_GAS, sendChecked } from "./checkedSend.ts";
import { tradeRef, type Account, type Chain, type Received, type Trade } from "./chain.ts";
import { dollarsToMicros, percentText, percentToBps } from "./money.ts";
import { HUB, USDC, VAULT_NAME } from "./pins.ts";
import { ask, done, refused, type FollowUp, type Reply } from "./reply.ts";
import { formatRuleMessage } from "./ruleMessage.ts";
import { receivedText, stocksReply, swapReply, type SwapInput } from "./swaps.ts";
import { availableNow, earningNet, feeOnAll, grossFor, totalUsdc } from "./withdrawal.ts";

export interface RuleChoice {
  readonly percent?: number | undefined;
  readonly dollarsPerTrade?: number | undefined;
  readonly tradeTypes?: readonly TxType[] | undefined;
}

export interface PlanInput extends RuleChoice {
  readonly wallet?: Address | undefined;
  readonly budgetUsd?: number | undefined;
  readonly walletCanSign?: boolean | undefined;
}

export interface SetupInput extends RuleChoice {
  readonly wallet: Address;
  readonly budgetUsd?: number | undefined;
  readonly walletCanSign?: boolean | undefined;
  readonly userAgreed?: boolean | undefined;
  readonly sentTxHashes?: readonly Hash[] | undefined;
}

export interface SubmitInput {
  readonly wallet: Address;
  readonly message?: string | undefined;
  readonly signature?: Hex | undefined;
  readonly txHashes?: readonly Hash[] | undefined;
  readonly tradeTxHashes?: readonly Hash[] | undefined;
}

export const MIN_BUDGET_USD = 1;
export const MAX_BUDGET_USD = 10_000;
export const DEFAULT_PERCENT = 10;
export const DEFAULT_BUDGET_USD = 50;

const EARN_FROM_MICROS = 1_000_000n;
const CENT = 10_000n;
const FEED_DRIFT_BPS = 500n;
const STATUS_MISSED_TIMEOUT_MS = 12_000;
const ALL_TYPES: readonly TxType[] = ["buy", "sell", "send"];

const RISK =
  `USDC savings can earn interest in ${VAULT_NAME}, a lending vault on Morpho. The rate changes, and a vault can lose money. STAQ keeps 10% of interest earned and never takes a cut of what was saved.`;

const ABOUT =
  "STAQ saves a small slice of every trade into a savings account that only the user's own wallet can withdraw from. It works on Base with USDC. STAQ never holds a key and can never block a withdrawal; what comes back, and when, depends on the lending vault and its available liquidity.";

const WHY_NOT: Readonly<Record<string, string>> = {
  tx_failed: "That trade failed on chain, so there is nothing to save from.",
  tx_pending: "That trade isn't confirmed yet.",
  not_wallet_tx: "That transaction wasn't made by this wallet.",
  unsupported_chain: "That transaction isn't on Base.",
  staq_tx: "That was a STAQ swap, save or withdrawal, so it doesn't trigger another save.",
  unpriceable: "STAQ has no price it trusts for that trade, so it saved nothing.",
  disabled: "Saving is switched off for this wallet.",
  ineligible_type: "The user's rule doesn't cover that kind of transaction.",
  dust: "The save would be under a cent, so it was skipped.",
  insufficient_balance: "The wallet doesn't hold enough USDC for this save.",
  no_rule: "Saving isn't set up for this wallet yet.",
  not_deployed: "The savings account isn't open yet.",
};

const whyNot = (reason: string): string => WHY_NOT[reason] ?? "STAQ skipped that trade.";

export class Staq {
  private readonly chain: Chain;
  private readonly api: StaqApi;
  private readonly now: () => Date;
  private readonly salt: () => Hex;

  constructor(
    chain: Chain,
    api: StaqApi,
    now: () => Date = () => new Date(),
    salt: () => Hex = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
  ) {
    this.chain = chain;
    this.api = api;
    this.now = now;
    this.salt = salt;
  }

  swap(input: SwapInput): Promise<Reply> {
    return swapReply(this.chain, (wallet) => this.storedRule(wallet), input);
  }

  stocks(input: { wallet?: Address | undefined }): Promise<Reply> {
    return stocksReply(this.chain, input);
  }

  async viewOnlyStatus(input: { wallet?: Address | undefined }): Promise<Reply> {
    if (input.wallet === undefined) return ask(ABOUT, "Which wallet address on Base should I look up?");
    const [account, stored] = await Promise.all([this.chain.account(input.wallet), this.storedRule(input.wallet)]);
    const { savings } = account;
    const others = otherSavings(account);
    const rule =
      stored === undefined
        ? "No automatic saving rule is stored for it."
        : `Its rule is to ${describeRule(stored.rule)}${stored.rule.enabled ? "" : ", and it is paused"}.`;
    return done(
      [
        `This wallet has ${roundedUsd(totalUsdc(savings))} in USDC savings${savings.shares > 0n ? `, ${roundedUsd(earningNet(savings))} of it earning interest` : ""}.`,
        ...(others.length === 0 ? [] : [`Also saved: ${others.join(", ")}.`]),
        rule,
      ].join(" "),
      { savedUsdc: units(totalUsdc(savings)), earningUsdc: units(earningNet(savings)), otherSavings: others }
    );
  }

  async status(input: { wallet?: Address | undefined }): Promise<Reply> {
    if (input.wallet === undefined) {
      return ask(
        ABOUT,
        "Which wallet on Base should I use? If you don't have one connected, connect a wallet that can send transactions first.",
        { tool: "staq_status", arguments: {}, fillIn: "wallet" }
      );
    }
    const wallet = input.wallet;
    const [account, stored] = await Promise.all([this.chain.account(wallet), this.storedRule(wallet)]);
    const on = stored?.rule.enabled === true;
    const missed = on && account.open ? await this.missedCount(wallet) : undefined;
    const { savings } = account;
    const others = otherSavings(account);

    const lines = [
      `Savings: ${roundedUsd(totalUsdc(savings))} in USDC${savings.shares > 0n ? `, ${roundedUsd(earningNet(savings))} of it earning interest` : ""}.`,
      ...(others.length === 0 ? [] : [`Also saved: ${others.join(", ")}.`]),
      stored === undefined
        ? account.budget > 0n && account.open
          ? "Saving is open on chain, with no rule stored at STAQ."
          : "Automatic saving isn't set up."
        : `Rule: ${describeRule(stored.rule)}${on ? "" : " (paused)"}.`,
      `Budget left: ${usd(account.budget)}.`,
      ...blockers(account, on),
      ...(missed ? [`${missed} recent trade${missed === 1 ? "" : "s"} still to save.`] : []),
    ];
    const details = {
      wallet,
      savingsAccount: account.reserve,
      savingsAccountOpen: account.open,
      savedUsdc: units(totalUsdc(savings)),
      earningUsdc: units(earningNet(savings)),
      idleUsdc: units(savings.idleUsdc),
      otherSavings: others,
      savingOn: on,
      budgetLeftUsdc: units(account.budget),
      walletUsdc: units(account.walletUsdc),
      walletEth: formatTokenAmount(account.walletEth, 18),
      ...(missed === undefined ? {} : { missedSaves: missed }),
    };
    if (missed) {
      return {
        say: lines.join(" "),
        next: { do: "call_tool", then: { tool: "staq_report_trade", arguments: { wallet } } },
        details,
      };
    }
    return done(lines.join(" "), details);
  }

  async plan(input: PlanInput): Promise<Reply> {
    const rule = chosenRule(input);
    if (typeof rule === "string") return refused(rule);
    const budget = chosenBudget(input.budgetUsd ?? DEFAULT_BUDGET_USD);
    if (typeof budget === "string") return refused(budget);

    const account = input.wallet === undefined ? undefined : await this.chain.account(input.wallet);
    const say = [
      `The plan: ${describeRule(rule)}, up to a total budget of ${usd(budget)} in USDC.`,
      "Saving stops when the budget runs out, until the user sets a new one.",
      "The money goes to a savings account only this wallet can withdraw from, at any time.",
      RISK,
      ...(requiresSecondConfirmation(rule) ? [`${ruleSize(rule)} is a big slice of each trade, so check that's intended.`] : []),
      ...(account === undefined ? ["A wallet on Base is needed to switch it on."] : needs(account)),
    ].join(" ");
    return ask(say, "Shall I switch this on?", {
      tool: "staq_setup",
      arguments: {
        ...(input.wallet === undefined ? {} : { wallet: input.wallet }),
        ...ruleArguments(rule),
        budgetUsd: Number(formatTokenAmount(budget, 6)),
        ...(input.walletCanSign === false ? { walletCanSign: false } : {}),
        userAgreed: true,
      },
      ...(input.wallet === undefined ? { fillIn: "wallet" } : {}),
    });
  }

  async setup(input: SetupInput): Promise<Reply> {
    const { wallet } = input;
    const canSign = input.walletCanSign !== false;
    const waiting = await this.settle(wallet, input.sentTxHashes, "staq_setup", { ...input });
    if (waiting) return waiting;

    const [account, stored] = await Promise.all([this.chain.account(wallet), this.storedRule(wallet)]);
    const rule = chosenRule(input, stored?.rule);
    if (typeof rule === "string") return refused(rule);
    const budget = input.budgetUsd === undefined ? undefined : chosenBudget(input.budgetUsd);
    if (typeof budget === "string") return refused(budget);
    if (budget === undefined && account.budget === 0n) {
      return ask("Saving needs a budget: the most STAQ may save in total before asking again.", "How much, in dollars?", {
        tool: "staq_setup",
        arguments: { ...ruleArguments(rule), wallet },
        fillIn: "budgetUsd",
      });
    }

    const again: FollowUp = {
      tool: "staq_setup",
      arguments: {
        wallet,
        ...ruleArguments(rule),
        ...(input.budgetUsd === undefined ? {} : { budgetUsd: input.budgetUsd }),
        ...(canSign ? {} : { walletCanSign: false }),
        userAgreed: true,
      },
    };
    if (input.userAgreed !== true) {
      return ask(
        `This turns on: ${describeRule(rule)}${budget === undefined ? "" : `, with a budget of ${usd(budget)}`}. ${RISK}`,
        "Has the user agreed to exactly this?",
        again
      );
    }

    if (!canSign && stored !== undefined && !sameRule(stored.rule, rule)) {
      return refused(
        stored.rule.enabled
          ? `This wallet already has a rule stored at STAQ (${describeRule(stored.rule)}). Changing it needs a signed message, so use a wallet connection that can sign.`
          : "Saving is paused for this wallet. Switching it back on needs a signed message, so use a wallet connection that can sign. Nothing was changed."
      );
    }

    const budgetSet = budget === undefined || (account.budget <= budget && account.budget >= budget - OPENING_UNITS);
    const calls = [
      ...(budgetSet || budget === undefined ? [] : [setBudget(budget)]),
      ...(account.open ? [] : [openSavings(wallet)]),
    ];
    if (calls.length > 0) {
      const blocked = blockedBy(account, account.open ? 0n : OPENING_UNITS);
      if (blocked) return refused(blocked);
      return this.sendChecked("Nearly there. The wallet needs to approve this.", account, calls, {
        ...again,
        fillIn: "sentTxHashes",
      });
    }

    if (stored !== undefined && sameRule(stored.rule, rule)) {
      return done(`Saving is on: ${describeRule(rule)}. ${AFTER_EVERY_TRADE}`);
    }
    if (!canSign) {
      return done(
        `Saving is on: ${describeRule(rule)}. This wallet can't sign messages, so STAQ doesn't store the rule: remember it, and pass it to staq_report_trade right after every trade, before replying to the user.`,
        { remember: ruleArguments(rule) }
      );
    }
    return this.signRule(wallet, rule, "One signature switches it on. It moves no money.");
  }

  async reportTrade(input: RuleChoice & { wallet: Address; tradeTxHash?: Hash | undefined }): Promise<Reply> {
    const { wallet, tradeTxHash } = input;
    const [account, stored] = await Promise.all([this.chain.account(wallet), this.storedRule(wallet)]);
    if (stored && !stored.rule.enabled) return done("Saving is paused for this wallet, so nothing was saved.");
    const rule = stored?.rule ?? (hasChoice(input) ? chosenRule(input) : undefined);
    if (typeof rule === "string") return refused(rule);
    if (rule === undefined) {
      return ask("Saving isn't set up for this wallet yet.", "Would you like to save a slice of each trade?", {
        tool: "staq_plan",
        arguments: { wallet },
      });
    }
    if (!account.open) return this.finishSetup(account, rule, stored === undefined);

    if (tradeTxHash === undefined) return this.catchUp(account, stored);
    return this.saveForTrade(account, stored, rule, tradeTxHash);
  }

  async saveNow(input: { wallet: Address; amountUsd: number }): Promise<Reply> {
    const amount = dollarsToMicros(input.amountUsd);
    if (amount === undefined || amount <= 0n) return refused("The amount must be a positive number of dollars.");
    const account = await this.chain.account(input.wallet);
    const blocked = blockedBy(account, amount);
    if (blocked) return refused(blocked);

    const calls = [
      ...(account.budget < amount ? [setBudget(account.budget + amount)] : []),
      save(amount, commandRef(input.wallet, amount, this.salt())),
    ];
    const stored = await this.storedRule(input.wallet).catch(() => undefined);
    return this.sendChecked(
      `Saving ${usd(amount)} now. Send this once: asking for it again makes a second save.`,
      account,
      [...calls, ...earnAfter(account, amount, stored?.rule)],
      { tool: "staq_submit", arguments: { wallet: input.wallet }, fillIn: "txHashes" }
    );
  }

  async claim(input: { wallet: Address; amountUsd?: number | undefined; everything?: boolean | undefined }): Promise<Reply> {
    const account = await this.chain.account(input.wallet);
    const { savings } = account;
    const total = totalUsdc(savings);
    if (!account.open || (total === 0n && savings.others.length === 0)) return done("There is nothing saved to withdraw yet.");
    if (input.amountUsd !== undefined && input.everything) return refused("Give either an amount or everything, not both.");
    if (input.amountUsd === undefined && input.everything !== true) {
      return ask(`There is ${usd(total)} in USDC savings.`, "How much would you like to withdraw, or everything?", {
        tool: "staq_claim",
        arguments: { wallet: input.wallet },
        fillIn: "amountUsd, or everything: true",
      });
    }

    const available = availableNow(savings);
    const then: FollowUp = { tool: "staq_submit", arguments: { wallet: input.wallet }, fillIn: "txHashes" };
    if (input.everything) {
      if (available < total) return this.claimWhatIsFree(account, available, total, then);
      const fee = feeOnAll(savings);
      const calls = [
        ...(savings.shares > 0n
          ? [withdrawAllUsdc(account.reserve)]
          : savings.idleUsdc > 0n
            ? [withdrawUsdc(account.reserve, savings.idleUsdc)]
            : []),
        ...(savings.others.length === 0 ? [] : [withdrawTokens(account.reserve, savings.others)]),
      ];
      const also = savings.others.map((token) => token.symbol);
      return this.sendChecked(
        `Withdrawing everything: about ${usd(total)} in USDC${also.length === 0 ? "" : `, plus ${also.join(", ")}`}, to the user's own wallet.${feeNote(fee)}`,
        account,
        calls,
        then
      );
    }

    const amount = dollarsToMicros(input.amountUsd ?? 0);
    if (amount === undefined || amount <= 0n) return refused("The amount must be a positive number of dollars.");
    if (amount > total) return refused(`There is only ${usd(total)} saved in USDC.`);
    if (amount > available) return this.partlyLiquid(input.wallet, available, total);
    const { calls, fee } = await this.usdcOut(account, amount);
    return this.sendChecked(`Withdrawing ${usd(amount)} to the user's own wallet.${feeNote(fee)}`, account, calls, then);
  }

  private async usdcOut(account: Account, amount: bigint): Promise<{ calls: Call[]; fee: bigint }> {
    const { savings, reserve } = account;
    const short = amount > savings.idleUsdc ? amount - savings.idleUsdc : 0n;
    const gross = grossFor(short, savings);
    return {
      calls: [
        ...(short === 0n ? [] : [stopEarning(reserve, atMost(await this.chain.sharesToWithdraw(gross), savings.shares))]),
        withdrawUsdc(reserve, amount),
      ],
      fee: savings.vaultValue === 0n ? 0n : (feeOnAll(savings) * gross) / savings.vaultValue,
    };
  }

  private async claimWhatIsFree(account: Account, available: bigint, total: bigint, then: FollowUp): Promise<Reply> {
    const { others } = account.savings;
    if (others.length === 0) return this.partlyLiquid(account.wallet, available, total);
    const { calls, fee } = available < CENT ? { calls: [], fee: 0n } : await this.usdcOut(account, available);
    const leaving = [...(calls.length === 0 ? [] : [`${usd(available)} in USDC`]), ...others.map((token) => token.symbol)];
    return this.sendChecked(
      `The lending vault is short of free cash, so ${usd(total - (calls.length === 0 ? 0n : available))} stays saved for now and can be withdrawn later. Withdrawing the rest, ${leaving.join(", ")}, to the user's own wallet.${feeNote(fee)}`,
      account,
      [...calls, withdrawTokens(account.reserve, others)],
      then
    );
  }

  async stop(input: {
    wallet: Address;
    walletCanSign?: boolean | undefined;
    sentTxHashes?: readonly Hash[] | undefined;
  }): Promise<Reply> {
    const { wallet } = input;
    const canSign = input.walletCanSign !== false;
    const keep = { wallet, ...(canSign ? {} : { walletCanSign: false }) };
    const waiting = await this.settle(wallet, input.sentTxHashes, "staq_stop", { ...keep, sentTxHashes: input.sentTxHashes });
    if (waiting) return waiting;
    const account = await this.chain.account(wallet);
    if (account.budget > 0n) {
      return this.sendChecked("This stops all saving. Money already saved stays where it is.", account, [setBudget(0n)], {
        tool: "staq_stop",
        arguments: keep,
        fillIn: "sentTxHashes",
      });
    }
    const stored = await this.storedRule(wallet);
    if (canSign && stored?.rule.enabled) {
      return this.signRule(
        wallet,
        { ...stored.rule, enabled: false },
        "Saving has already stopped, because the budget is zero. This signature also pauses the rule, so agents stop trying."
      );
    }
    return done(`Saving is stopped. ${roundedUsd(totalUsdc(account.savings))} in USDC savings is still there to withdraw at any time.`);
  }

  async submit(input: SubmitInput): Promise<Reply> {
    if (input.message !== undefined || input.signature !== undefined) return this.submitSignature(input);
    if (input.txHashes === undefined || input.txHashes.length === 0) {
      return refused("Give either a message with its signature, or the transaction hashes.");
    }
    return this.submitTransactions(input.wallet, input.txHashes, input.tradeTxHashes ?? []);
  }

  private async submitSignature(input: SubmitInput): Promise<Reply> {
    const { wallet, message, signature } = input;
    if (message === undefined || signature === undefined) return refused("Both the message and its signature are needed.");
    try {
      await this.api.setRule(wallet, message, signature);
    } catch (error) {
      if (error instanceof ApiRefusal && error.status < 500) {
        return refused(
          "STAQ didn't accept that signature. It may have expired, or the text was changed. Run staq_setup or staq_stop again for a fresh message."
        );
      }
      throw error;
    }
    const stored = await this.storedRule(wallet);
    if (stored?.rule.enabled !== true) return done("Saving is paused. Money already saved stays where it is.");
    return done(`Saving is on: ${describeRule(stored.rule)}. ${AFTER_EVERY_TRADE}`);
  }

  private async submitTransactions(
    wallet: Address,
    txHashes: readonly Hash[],
    tradeTxHashes: readonly Hash[]
  ): Promise<Reply> {
    const { reserve } = await this.chain.account(wallet);
    const outcomes = await Promise.all(
      txHashes.map(async (hash) => ({ hash, outcome: await this.chain.outcome(wallet, reserve, hash) }))
    );
    if (outcomes.some(({ outcome }) => outcome.status === "pending")) {
      return {
        say: "The transaction isn't confirmed yet. Don't send it again.",
        next: {
          do: "call_tool",
          then: { tool: "staq_submit", arguments: { wallet, txHashes, ...(tradeTxHashes.length ? { tradeTxHashes } : {}) } },
        },
      };
    }

    const tradeOf = new Map(tradeTxHashes.map((trade) => [tradeRef(trade).toLowerCase(), trade]));
    const totals = { saved: 0n, withdrawn: 0n, invested: 0n, stocks: 0n, fee: 0n, other: false, failed: 0 };
    const received: Received = {};
    let unrecorded = 0;
    for (const { hash, outcome } of outcomes) {
      if (outcome.status !== "success") {
        totals.failed += 1;
        continue;
      }
      totals.withdrawn += outcome.withdrawnUsdc;
      totals.invested += outcome.invested;
      totals.other ||= outcome.withdrewOther;
      totals.saved += outcome.savedBySwap;
      totals.stocks += outcome.stocksSaved;
      totals.fee += outcome.swapFee;
      for (const [symbol, amount] of Object.entries(outcome.received) as [TokenSymbol, bigint][]) {
        received[symbol] = (received[symbol] ?? 0n) + amount;
      }
      for (const { ref, amount } of outcome.saves) {
        totals.saved += amount;
        const trade = tradeOf.get(ref.toLowerCase());
        if (trade === undefined) continue;
        const recorded = await this.api.confirm(wallet, trade, hash).then(() => true, () => false);
        if (!recorded) unrecorded += 1;
      }
    }

    const { savings } = await this.chain.account(wallet);
    const arrived = receivedText(received);
    const happened = [
      ...(arrived.length > 0 ? [`The swap is done: ${arrived.join(" and ")} arrived in the wallet.`] : []),
      ...(totals.stocks > 0n ? [`${amountText("DOZEN", totals.stocks)} went into the user's savings.`] : []),
      ...(totals.fee > 0n ? [`STAQ's fee was ${usd(totals.fee)}.`] : []),
      ...(totals.saved > 0n ? [`Saved ${usd(totals.saved)}.`] : []),
      ...(totals.withdrawn > 0n ? [`Withdrew ${usd(totals.withdrawn)} to the wallet.`] : []),
      ...(totals.other ? ["Withdrew the other tokens too."] : []),
      ...(totals.invested > 0n ? [`${usd(totals.invested)} started earning interest.`] : []),
      ...(totals.failed > 0 ? [`${totals.failed} transaction${totals.failed === 1 ? "" : "s"} failed and did nothing.`] : []),
    ];
    if (happened.length === 0) return refused("Those transactions contain no STAQ swap, save or withdrawal for this wallet.");
    return done(`${happened.join(" ")} Savings now: ${roundedUsd(totalUsdc(savings))} in USDC.`, {
      savedUsdc: units(totals.saved),
      withdrawnUsdc: units(totals.withdrawn),
      failed: totals.failed,
      ...(unrecorded > 0 ? { note: "The money is safely saved on chain. STAQ's history hasn't recorded it." } : {}),
    });
  }

  private async saveForTrade(account: Account, stored: StoredRule | undefined, rule: Rule, tradeTx: Hash): Promise<Reply> {
    const { wallet, reserve } = account;
    const ref = tradeRef(tradeTx);
    if (await this.chain.alreadySaved(wallet, ref)) return done("That trade has already been saved from.");
    const trade = await this.chain.trade(wallet, reserve, tradeTx);
    if (isSkip(trade)) return this.skipped(wallet, trade.reason, tradeTx, stored === undefined ? rule : undefined);

    const amount =
      stored === undefined
        ? withinTrade(evaluateRule(rule, trade.type, trade.usdMicros), trade)
        : await this.quotedAmount(account, stored, trade, tradeTx);
    if (typeof amount === "string") return refused(amount);
    if (isSkip(amount)) return this.skipped(wallet, amount.reason, tradeTx);

    const blocked = blockedBy(account, amount);
    if (blocked) return refused(blocked);
    if (account.budget < amount) return this.budgetSpent(account, amount, rule, stored === undefined);

    return this.sendChecked(
      `Saving ${usd(amount)} from that ${trade.type}.`,
      account,
      [save(amount, ref), ...earnAfter(account, amount, rule)],
      { tool: "staq_submit", arguments: { wallet, tradeTxHashes: [tradeTx] }, fillIn: "txHashes" }
    );
  }

  private async quotedAmount(
    account: Account,
    stored: StoredRule,
    trade: Trade,
    tradeTx: Hash
  ): Promise<bigint | Skip | string> {
    const answer = await this.api.quote(account.wallet, tradeTx);
    if (answer.decision === "skip") return { kind: "skip", reason: answer.reason as Skip["reason"] };
    return checkedAmount(account, stored, trade, answer.quote);
  }

  private async catchUp(account: Account, stored: StoredRule | undefined): Promise<Reply> {
    const { wallet, reserve } = account;
    if (stored === undefined) {
      return refused("STAQ stores no rule for this wallet, so it can't look for missed trades. Pass the trade's transaction hash.");
    }
    const missed = await this.api.missed(wallet);
    if (missed.length === 0) return done("No missed saves in the last 24 hours.");

    const checked = await Promise.all(missed.map((entry) => this.checkMissed(account, stored, entry)));
    const spendable = account.budget < account.walletUsdc ? account.budget : account.walletUsdc;
    let total = 0n;
    const saves: { readonly amount: bigint; readonly tradeTx: Hash }[] = [];
    for (const entry of checked) {
      if (entry === undefined || total + entry.amount > spendable) continue;
      total += entry.amount;
      saves.push(entry);
    }
    if (saves.length === 0) {
      const first = checked.find((entry) => entry !== undefined);
      if (first === undefined) return refused("STAQ found missed trades, but none passed its own checks, so nothing was saved.");
      return account.walletUsdc < first.amount
        ? refused(lowUsdc(account.walletUsdc, first.amount))
        : this.budgetSpent(account, first.amount, stored.rule, false);
    }

    const left = missed.length - saves.length;
    return this.sendChecked(
      `${saves.length} missed save${saves.length === 1 ? "" : "s"} from the last 24 hours, ${usd(total)} in all.${left > 0 ? ` ${left} more couldn't be covered or checked.` : ""}`,
      account,
      saves.map((entry) => save(entry.amount, tradeRef(entry.tradeTx))),
      { tool: "staq_submit", arguments: { wallet, tradeTxHashes: saves.map((entry) => entry.tradeTx) }, fillIn: "txHashes" },
      saves.length === 1
    );
  }

  private async checkMissed(account: Account, stored: StoredRule, entry: MissedSave) {
    if (await this.chain.alreadySaved(account.wallet, tradeRef(entry.tradeTx))) return undefined;
    const trade = await this.chain.trade(account.wallet, account.reserve, entry.tradeTx).catch(() => undefined);
    if (trade === undefined || isSkip(trade)) return undefined;
    const amount = checkedAmount(account, stored, trade, entry.quote);
    return typeof amount === "string" ? undefined : { amount, tradeTx: entry.tradeTx };
  }

  private sendChecked(
    say: string,
    account: Account,
    calls: readonly Call[],
    then: FollowUp,
    canBatch = true
  ): Promise<Reply> {
    return sendChecked(this.chain, say, account, calls, then, canBatch);
  }

  private async settle(
    wallet: Address,
    sent: readonly Hash[] | undefined,
    tool: string,
    args: Readonly<Record<string, unknown>>
  ): Promise<Reply | undefined> {
    if (sent === undefined || sent.length === 0) return undefined;
    const outcomes = await Promise.all(sent.map((hash) => this.chain.outcome(wallet, wallet, hash)));
    if (outcomes.some((outcome) => outcome.status === "failed")) {
      return refused("One of those transactions failed on chain. Call the tool again without sentTxHashes to see what's left to do.");
    }
    if (outcomes.every((outcome) => outcome.status === "success")) return undefined;
    return {
      say: "Those transactions aren't confirmed yet. Don't send them again.",
      next: { do: "call_tool", then: { tool, arguments: args } },
    };
  }

  private async signRule(wallet: Address, rule: Rule, say: string): Promise<Reply> {
    const message = formatRuleMessage(wallet, rule, await this.api.nonce(wallet), this.now());
    return {
      say: `${say} It expires in 5 minutes.`,
      next: {
        do: "sign_message",
        from: wallet,
        message,
        then: { tool: "staq_submit", arguments: { wallet, message }, fillIn: "signature" },
      },
    };
  }

  private finishSetup(account: Account, rule: Rule, agentKeepsRule: boolean): Reply {
    const hasBudget = account.budget > 0n;
    const budget = hasBudget
      ? `within the ${usd(account.budget)} budget already set`
      : `up to a total budget of $${DEFAULT_BUDGET_USD} in USDC, or another amount the user names`;
    return ask(
      `The savings account isn't open yet, so nothing was saved. Opening it lets STAQ ${describeRule(rule)}, ${budget}. ${RISK}`,
      "Shall I finish setting it up?",
      {
        tool: "staq_setup",
        arguments: {
          wallet: account.wallet,
          ...ruleArguments(rule),
          ...(hasBudget ? {} : { budgetUsd: DEFAULT_BUDGET_USD }),
          ...(agentKeepsRule ? { walletCanSign: false } : {}),
          userAgreed: true,
        },
      }
    );
  }

  private budgetSpent(account: Account, amount: bigint, rule: Rule, agentKeepsRule: boolean): Reply {
    return ask(
      `This save is ${usd(amount)}, but only ${usd(account.budget)} of the savings budget is left. Nothing was saved.`,
      "Would you like to set a new budget? How much, in dollars?",
      {
        tool: "staq_setup",
        arguments: {
          wallet: account.wallet,
          ...ruleArguments(rule),
          ...(agentKeepsRule ? { walletCanSign: false } : {}),
          userAgreed: true,
        },
        fillIn: "budgetUsd",
      }
    );
  }

  private partlyLiquid(wallet: Address, available: bigint, total: bigint): Reply {
    return ask(
      `The lending vault can only pay out part of it right now: ${usd(available)} of ${usd(total)}. The rest stays saved and can be withdrawn when the vault has more free cash.`,
      `Withdraw ${usd(available)} now?`,
      {
        tool: "staq_claim",
        arguments: { wallet, amountUsd: Number(formatTokenAmount((available / 10_000n) * 10_000n, 6)) },
      }
    );
  }

  private skipped(wallet: Address, reason: string, tradeTxHash: Hash, rule?: Rule): Reply {
    if (reason !== "tx_pending") return done(whyNot(reason));
    return {
      say: whyNot(reason),
      next: {
        do: "call_tool",
        then: { tool: "staq_report_trade", arguments: { wallet, tradeTxHash, ...(rule ? ruleArguments(rule) : {}) } },
      },
    };
  }

  private async missedCount(wallet: Address): Promise<number | undefined> {
    return this.api.missed(wallet, STATUS_MISSED_TIMEOUT_MS).then(
      (missed) => missed.length,
      () => undefined
    );
  }

  private storedRule(wallet: Address): Promise<StoredRule | undefined> {
    return this.api.rule(wallet);
  }
}

const AFTER_EVERY_TRADE = "After every buy, sell or send, call staq_report_trade with its transaction hash before replying to the user.";

const otherSavings = (account: Account): string[] =>
  account.savings.others.map((token) => `${formatTokenAmount(token.amount, token.decimals)} ${token.symbol}`);
const units = (amount: bigint): string => formatTokenAmount(amount, 6);
const atMost = (value: bigint, limit: bigint): bigint => (value < limit ? value : limit);
const feeNote = (fee: bigint): string => (fee > 0n ? ` STAQ's 10% of the interest comes to about ${usd(fee)}.` : "");
const lowUsdc = (has: bigint, needs: bigint): string =>
  `The wallet holds ${usd(has)} of USDC and this needs ${usd(needs)}. Nothing was saved.`;

const hasChoice = (choice: RuleChoice): boolean => choice.percent !== undefined || choice.dollarsPerTrade !== undefined;

function chosenRule(choice: RuleChoice, current?: Rule): Rule | string {
  if (choice.percent !== undefined && choice.dollarsPerTrade !== undefined) {
    return "Choose either a percentage or a fixed dollar amount per trade, not both.";
  }
  const types = choice.tradeTypes ?? current?.types ?? ALL_TYPES;
  const common = { enabled: true, types: ALL_TYPES.filter((type) => types.includes(type)), split: current ? splitOf(current) : ALL_MORPHO };
  let rule: Rule;
  if (choice.dollarsPerTrade !== undefined) {
    const fixedUsdMicros = dollarsToMicros(choice.dollarsPerTrade);
    if (fixedUsdMicros === undefined) return "That dollar amount isn't valid.";
    rule = { ...common, mode: "fixed", fixedUsdMicros };
  } else if (choice.percent === undefined && current !== undefined) {
    rule = { ...current, ...common };
  } else {
    const rateBps = percentToBps(choice.percent ?? DEFAULT_PERCENT);
    if (rateBps === undefined) return "The percentage can have at most two decimals.";
    rule = { ...common, mode: "percent", rateBps };
  }
  return validateRule(rule) === undefined ? rule : "Saving works from 0.01% to 50% of a trade, or $0.01 to $1,000 per trade.";
}

function chosenBudget(dollars: number): bigint | string {
  const micros = dollarsToMicros(dollars);
  if (micros === undefined || dollars < MIN_BUDGET_USD || dollars > MAX_BUDGET_USD) {
    return `The budget must be between $${MIN_BUDGET_USD} and $${MAX_BUDGET_USD.toLocaleString("en-US")}.`;
  }
  return micros;
}

const ruleSize = (rule: Rule): string => (rule.mode === "percent" ? percentText(rule.rateBps) : usd(rule.fixedUsdMicros));

function describeRule(rule: Rule): string {
  const types = [...rule.types];
  const last = types.pop();
  const every = types.length === 0 ? last : `${types.join(", ")} and ${last}`;
  const stocks = splitOf(rule).stocksBps;
  return `save ${ruleSize(rule)} ${rule.mode === "percent" ? "of" : "from"} every ${every}${stocks > 0n ? `, ${percentText(stocks)} of it for stocks` : ""}`;
}

const ruleArguments = (rule: Rule): Record<string, unknown> => ({
  ...(rule.mode === "percent"
    ? { percent: Number(formatTokenAmount(rule.rateBps, 2)) }
    : { dollarsPerTrade: Number(formatTokenAmount(rule.fixedUsdMicros, 6)) }),
  tradeTypes: [...rule.types],
});

function sameRule(a: Rule, b: Rule): boolean {
  return a.enabled === b.enabled && describeRule(a) === describeRule(b);
}

function needs(account: Account): string[] {
  return [
    ...(account.walletEth === 0n ? [NO_GAS] : []),
    ...(account.walletUsdc === 0n ? ["The wallet has no USDC. Saves come from USDC, so it needs some first."] : []),
  ];
}

function blockers(account: Account, on: boolean): string[] {
  if (!on) return [];
  return [
    ...(account.open ? [] : ["Saving can't start until the savings account is open: run staq_setup."]),
    ...(account.open && account.budget === 0n ? ["Saving has stopped because the budget is used up."] : []),
    ...needs(account),
  ];
}

function blockedBy(account: Account, amount: bigint): string | undefined {
  return account.walletUsdc < amount ? lowUsdc(account.walletUsdc, amount) : undefined;
}

function earnAfter(account: Account, amount: bigint, rule: Rule | undefined): Call[] {
  if (rule !== undefined && splitOf(rule).stocksBps > 0n) return [];
  const idle = account.savings.idleUsdc + amount;
  return idle < EARN_FROM_MICROS ? [] : [{ ...startEarning(account.reserve, idle), optional: true }];
}

function withinTrade(amount: bigint | Skip, trade: Trade): bigint | Skip | string {
  if (isSkip(amount) || amount <= trade.usdMicros) return amount;
  return `The save (${usd(amount)}) would be bigger than the trade itself (${usd(trade.usdMicros)}), so nothing was saved.`;
}

function checkedAmount(account: Account, stored: StoredRule, trade: Trade, quote: UntrustedQuote): bigint | string {
  const seen = trade.pricedByFeed ? trade.usdMicros + (trade.usdMicros * FEED_DRIFT_BPS) / 10_000n : trade.usdMicros;
  const checked = checkSave({
    quote,
    derived: { wallet: account.wallet, chainId: 8453, hub: HUB, reserve: account.reserve, onChainOwner: account.wallet },
    authorized: { rule: stored.rule, version: stored.version, wallet: account.wallet, chainId: 8453 },
    pinnedFundingToken: USDC,
    pinnedFundingDecimals: 6,
    evidence: { kind: "stable_leg", usdMicros: seen as UsdMicros },
    executedType: trade.type,
    execution: undefined,
    chainId: 8453,
  });
  if (isRefusal(checked)) {
    return `STAQ's answer for that trade didn't match what this server sees on chain (${checked.reason}), so nothing was saved.`;
  }
  return checked.amountWithoutBuy;
}
