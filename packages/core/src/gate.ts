/**
 * The acceptance gate: what an agent must check before it moves money.
 *
 * This is the normative definition of the checks written in prose in
 * `skill/staq/SKILL.md`. It lives here, as code with tests, because the
 * counterexamples that matter are not things a markdown file can be proved
 * against: a poisoned reserve address, a $1 rule answered with a $1,000 quote,
 * an approval whose selector is really a transfer, a claim that is really an
 * investment. Each of those is a test in `gate.test.ts`.
 *
 * A Bankr skill ships no scripts, so nothing here runs inside the skill. The
 * skill tells the agent to perform these checks by hand, and the encoders below
 * exist so the prose can be checked against something executable rather than
 * against its author's confidence.
 *
 * Two principles run through the whole file.
 *
 * **The API is evidence, never authority.** Every field arriving from STAQ is
 * typed as `string` and parsed here, never trusted as a number or an address.
 * The trust anchors are the pinned hub, the reserve the agent derived from that
 * hub on chain, and the rule the user actually signed.
 *
 * **Calldata is compared, not inspected.** The agent knows every argument of
 * every call it is supposed to make, so it can build the expected calldata and
 * require exact equality. That is strictly stronger than checking a destination
 * or a selector, and it is something an agent can do with string concatenation.
 */

import { applyBasisPoints, BPS_DENOMINATOR, type UsdMicros } from "./money.ts";
import { splitOf, type Rule, type TxType } from "./rules.ts";

/**
 * Why the gate refused.
 *
 * Deliberately not `SkipReason`. A skip is an ordinary answer to "should this
 * transaction save?" and the skill keeps skips silent. A refusal means the
 * answer STAQ gave could not be reconciled with what the user authorised or
 * with what is on chain, and the skill requires those to be surfaced. Folding
 * them into one list would let a security failure inherit a silent path.
 */
export const REFUSAL_REASONS = [
  /** No independently derived reserve on record, so there is nothing to check against. */
  "reserve_not_derived",
  /** The API's destination is not the reserve derived from the pinned hub. */
  "reserve_mismatch",
  /** A deployed reserve whose `owner()` is not the user's wallet. */
  "owner_mismatch",
  /**
   * No contract at the reserve yet. Saving into it would park money behind a
   * contract that does not exist, which only the owner's own `allocate` can
   * deploy. Funding waits for activation, so there is always a way out first.
   */
  "reserve_not_deployed",
  "chain_mismatch",
  "wallet_mismatch",
  "no_authorized_rule",
  "rule_disabled",
  /** The API reports more authority than the signature on record grants. */
  "rule_widened",
  /** The API is ahead of the rule on record, so the signed copy is out of date. */
  "rule_stale",
  "ineligible_type",
  /** The agent cannot say from its own execution what kind of transaction it made. */
  "type_unverifiable",
  /** The quote calls the transaction something other than what the agent executed. */
  "type_mismatch",
  /** A token that is not the single pinned funding asset. */
  "unsupported_token",
  /** Not a canonical decimal integer: a float, exponent, sign or hex string. */
  "amount_malformed",
  /** `amount` and `allocUsdMicros` disagree, so the two fields do not corroborate. */
  "amount_inconsistent",
  /** More than the signed rule can produce for this transaction. */
  "amount_exceeds_rule",
  /** Percent mode with no valuation evidence the agent can stand behind. */
  "amount_unverifiable",
  /** Past the ceiling pinned in the skill file, whatever the rule says. */
  "amount_exceeds_ceiling",
  /** This source transaction already has an execution record. */
  "duplicate_execution",
  /** Another worker holds the save claim for this source transaction. */
  "save_claimed_elsewhere",
  /** Calldata is not byte-for-byte what this step is supposed to be. */
  "calldata_unexpected",
  /** A step carrying non-zero native value. No STAQ flow has one. */
  "value_not_zero",
  "wrong_step_count",
  /**
   * `eth_call` from the user's wallet reverted, so the call cannot succeed.
   * The RPC is the caller's job; this is the vocabulary for reporting it, so the
   * skill and this module name the same refusals.
   *
   * Note what a simulation does *not* establish: a call to an address with no
   * code returns "0x" and reads as success, which is the no-op an unactivated
   * reserve produces. `eth_getCode` is what catches that, and simulation never
   * replaces it.
   */
  "simulation_reverted",
  "index_mismatch",
  "not_staq_index",
  "buy_not_in_rule",
  "stocks_balance_unverifiable",
  "buy_terms_invalid",
] as const;

export type RefusalReason = (typeof REFUSAL_REASONS)[number];

/**
 * Refusals the skill does not announce.
 *
 * Every other refusal means something STAQ returned disagreed with what the
 * user authorised, and that is said out loud. These mean only that the agent
 * lacks the evidence to save, which is routine: a swap between two tokens with
 * no USDC leg and no ETH leg has no value the agent can stand behind. Saving
 * nothing is still the answer; telling the user on every such trade is noise.
 */
export const QUIET_REFUSALS: readonly RefusalReason[] = ["amount_unverifiable"];

export interface Refusal {
  readonly kind: "refuse";
  readonly reason: RefusalReason;
  /** Operator-facing detail. Never a secret, a key, or a provider URL. */
  readonly detail?: string;
}

export function refuse(reason: RefusalReason, detail?: string): Refusal {
  return detail === undefined ? { kind: "refuse", reason } : { kind: "refuse", reason, detail };
}

export function isRefusal(value: unknown): value is Refusal {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "refuse"
  );
}

/**
 * Function selectors, as `cast sig` prints them.
 *
 * `investInVault` is listed among them on purpose. It is `onlyOwnerOrOperator`,
 * so the owner's own signature authorises it, and it targets the reserve like a
 * claim does. A check on the destination cannot tell the two apart, which is
 * precisely why the gate compares whole calldata instead.
 */
export const SELECTORS = {
  approve: "0x095ea7b3", // approve(address,uint256)
  allocate: "0x55be7f73", // allocate(address,uint256,bytes32)
  claim: "0xaad3ec96", // claim(address,uint256)
  claimAll: "0x1e2de0d1", // claimAll(address[])
  redeemAndClaim: "0x096c2224", // redeemAndClaim(address,address)
  investInVault: "0x355ad3af", // investInVault(address,uint256) - never a claim
  reserveOf: "0x9fa77b20", // reserveOf(address), read on the pinned hub
  owner: "0x8da5cb5b", // owner(), read on a deployed reserve
  execute: "0x3593564c",
  permit2Approve: "0x87517c45",
} as const;

/**
 * The most a single save may move, whatever a quote says.
 *
 * Pinned here rather than read from `/v1/health`, because a compromised API
 * would serve a compromised ceiling. It matches the spec's maximum fixed rule,
 * so no legitimate rule can produce a save above it.
 */
export const MAX_SAVE_USD_MICROS = 1_000_000_000n as UsdMicros; // $1,000

const HEX_WORD = 64;

function stripHex(value: string): string {
  return value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value;
}

/** Lowercased, 0x-prefixed. Comparison is on this form, never on mixed case. */
export function normalizeHex(value: string): string {
  return `0x${stripHex(value).toLowerCase()}`;
}

export function word(value: string): string {
  const hex = stripHex(value).toLowerCase();
  if (hex.length > HEX_WORD) throw new Error("value wider than one word");
  return hex.padStart(HEX_WORD, "0");
}

export function addressWord(address: string): string {
  return word(address);
}

export function uintWord(value: bigint): string {
  if (value < 0n) throw new Error("negative uint");
  return word(value.toString(16));
}

/** `approve(spender, amount)` */
export function encodeApprove(spender: string, amount: bigint): string {
  return `${SELECTORS.approve}${addressWord(spender)}${uintWord(amount)}`;
}

/** `allocate(token, amount, ref)` */
export function encodeAllocate(token: string, amount: bigint, ref: string): string {
  return `${SELECTORS.allocate}${addressWord(token)}${uintWord(amount)}${word(ref)}`;
}

/** `claim(token, amount)` */
export function encodeClaim(token: string, amount: bigint): string {
  return `${SELECTORS.claim}${addressWord(token)}${uintWord(amount)}`;
}

/** `redeemAndClaim(vault, token)` */
export function encodeRedeemAndClaim(vault: string, token: string): string {
  return `${SELECTORS.redeemAndClaim}${addressWord(vault)}${addressWord(token)}`;
}

/**
 * `claimAll(tokens)`. A dynamic array: a head word holding the offset to the
 * data, then the length, then one word per element.
 */
export function encodeClaimAll(tokens: readonly string[]): string {
  const offset = uintWord(32n);
  const length = uintWord(BigInt(tokens.length));
  const body = tokens.map((token) => addressWord(token)).join("");
  return `${SELECTORS.claimAll}${offset}${length}${body}`;
}

/**
 * What the agent derived and persisted when STAQ was enabled.
 *
 * `reserve` must be the answer to `reserveOf(wallet)` on the pinned `hub`, read
 * over a chain-8453 RPC. The address the enable response carried is not this
 * value, is not stored in its place, and is only ever compared against it.
 */
export interface DerivedReserve {
  readonly wallet: string;
  readonly chainId: number;
  readonly hub: string;
  readonly reserve: string;
  /**
   * `owner()` read from the reserve, once a contract exists there. Absent
   * before deployment. Activation is part of setup, so an absent owner means
   * the reserve is not ready to receive a save, and the gate refuses one.
   */
  readonly onChainOwner?: string;
}

/** The user's signed rule, as the agent persisted it. */
export interface AuthorizedRule {
  readonly rule: Rule;
  readonly version: number;
  readonly wallet: string;
  readonly chainId: number;
}

/**
 * A quote exactly as it arrives over the wire: every field a string, because
 * that is what JSON gives and parsing is the gate's job.
 */
export interface UntrustedQuote {
  readonly decision: string;
  readonly ref: string;
  readonly token: string;
  readonly amount: string;
  readonly to: string;
  readonly txType: string;
  readonly allocUsdMicros: string;
  /**
   * The rule version the API computed this quote with. Compared against the
   * signed copy on record, which is what lets a save skip fetching the rule
   * separately: a pause elsewhere comes back as a `disabled` skip, and any
   * other change elsewhere shows up as a version that is not the one held.
   */
  readonly ruleVersion: string;
  readonly stocks?: UntrustedStocks;
}

export interface UntrustedIndexBuy {
  readonly index: string;
  readonly indexSalt: string;
  readonly amountIn: string;
  readonly quotedOut: string;
  readonly minAmountOut: string;
  readonly to: string;
  readonly data: string;
  readonly value: string;
  readonly gasLimit: string;
  readonly deadline: string;
}

export interface UntrustedStocks {
  readonly shareOfSave: string;
  readonly waitingBefore: string;
  readonly waitingAfter: string;
  readonly buy?: UntrustedIndexBuy;
}

export interface StocksAuthorization {
  readonly waitingBefore: bigint;
}

/**
 * What the agent can say about the value of the trade it just made, without
 * asking STAQ.
 *
 * `stable_leg` is the ordinary case and needs no price source: one leg of the
 * trade was the pinned stablecoin, and a stablecoin inside its peg band is
 * worth its face value. `chainlink` covers a trade priced in ETH, read from the
 * pinned feed with the same four refusals the backend applies. `none` means the
 * agent cannot value the trade, and a percent rule then fails closed rather
 * than taking STAQ's word for the number.
 */
export type TradeEvidence =
  | { readonly kind: "stable_leg"; readonly usdMicros: UsdMicros }
  | {
      readonly kind: "chainlink";
      /** Amount of the ETH-denominated leg, in wei. */
      readonly amountWei: bigint;
      /** `answer` from `latestRoundData()`, 8 decimals on this feed. */
      readonly priceAnswer: bigint;
      readonly priceDecimals: number;
      readonly roundId: bigint;
      readonly answeredInRound: bigint;
      readonly updatedAt: bigint;
      readonly nowSeconds: bigint;
      readonly maxFeedAgeSeconds: bigint;
    }
  | { readonly kind: "none" };

/**
 * The state of a save for one source transaction, persisted before anything is
 * broadcast.
 *
 * Every state refuses a second attempt, `failed` included. A save is never
 * retried and never collected later, so a record existing at all is the answer.
 */
export type ExecutionState = "attempted" | "pending" | "confirmed" | "failed";

export interface ExecutionRecord {
  readonly chainId: number;
  readonly wallet: string;
  readonly sourceTxHash: string;
  readonly state: ExecutionState;
  readonly saveTxHash?: string;
}

/** The transfer the gate is willing to let through. */
export interface AcceptedSave {
  readonly kind: "accept";
  readonly token: string;
  readonly amount: bigint;
  readonly to: string;
  readonly usdMicros: UsdMicros;
  readonly buyAmountIn: bigint;
  readonly amountWithoutBuy: bigint;
}

/** A canonical decimal integer. No float, exponent, sign, hex or leading zero. */
export function parseIntegerString(value: string): bigint | undefined {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return undefined;
  return BigInt(value);
}

/**
 * Value the ETH leg of a trade, refusing the same four ways the backend does.
 *
 * A price is only evidence if the round completed, the answer is positive, the
 * round is the one that answered, and it is no older than the feed's heartbeat.
 * Each of those has been a real exploit somewhere.
 */
function valueFromChainlink(
  evidence: Extract<TradeEvidence, { kind: "chainlink" }>
): UsdMicros | Refusal {
  if (evidence.priceAnswer <= 0n) {
    return refuse("amount_unverifiable", "non-positive feed answer");
  }
  if (evidence.updatedAt === 0n) {
    return refuse("amount_unverifiable", "incomplete round");
  }
  if (evidence.answeredInRound < evidence.roundId) {
    return refuse("amount_unverifiable", "stale round");
  }
  if (
    evidence.nowSeconds > evidence.updatedAt &&
    evidence.nowSeconds - evidence.updatedAt > evidence.maxFeedAgeSeconds
  ) {
    return refuse("amount_unverifiable", "feed older than heartbeat");
  }

  // wei * (answer / 10^feedDecimals) expressed in micro-dollars, integer only.
  const scale = 10n ** BigInt(evidence.priceDecimals);
  const usd = (evidence.amountWei * evidence.priceAnswer) / (scale * 10n ** 12n);
  return usd as UsdMicros;
}

/** The USD value the agent is prepared to stand behind, or why it cannot. */
function valueTrade(evidence: TradeEvidence): UsdMicros | Refusal {
  switch (evidence.kind) {
    case "stable_leg":
      return evidence.usdMicros;
    case "chainlink":
      return valueFromChainlink(evidence);
    case "none":
      return refuse("amount_unverifiable", "no valuation evidence for a percent rule");
  }
}

export interface CheckSaveInput {
  readonly quote: UntrustedQuote;
  readonly derived: DerivedReserve;
  readonly authorized: AuthorizedRule | undefined;
  /** The single pinned funding token, from the skill's own address table. */
  readonly pinnedFundingToken: string;
  /** Decimals of that token. USDC is 6, which is what makes the par check exact. */
  readonly pinnedFundingDecimals: number;
  readonly evidence: TradeEvidence;
  /**
   * What the agent itself executed, classified the same way the API does: a
   * transfer that received nothing is a `send`, a swap into the pinned USDC or
   * USDT is a `sell`, any other swap is a `buy`. Undefined when the agent cannot
   * tell, which fails closed. The quote's `txType` is only ever compared
   * against this, never used in its place.
   */
  readonly executedType: TxType | undefined;
  /** Any existing record for this source transaction. */
  readonly execution: ExecutionRecord | undefined;
  readonly stocksAuthorization?: StocksAuthorization;
  readonly chainId: number;
}

/**
 * Everything that must hold before a save is transferred.
 *
 * Order matters only in that the cheapest and most fundamental checks come
 * first, so a refusal names the most basic thing that was wrong.
 */
export function checkSave(input: CheckSaveInput): AcceptedSave | Refusal {
  const { quote, derived, authorized, evidence } = input;

  if (quote.decision !== "allocate") {
    return refuse("calldata_unexpected", `not an allocation: ${quote.decision}`);
  }

  // The chain is checked against the agent's own record, not the response.
  if (derived.chainId !== input.chainId) {
    return refuse("chain_mismatch", `derived for ${derived.chainId}, acting on ${input.chainId}`);
  }

  // A reserve that was never derived on chain cannot be checked against
  // anything. Recording the API's own answer and comparing it to itself is the
  // hole this closes, so an absent derivation is a refusal, not a pass.
  if (!derived.reserve) return refuse("reserve_not_derived");

  if (normalizeHex(quote.to) !== normalizeHex(derived.reserve)) {
    return refuse("reserve_mismatch", "destination is not the reserve derived from the hub");
  }

  // The only way out of a reserve is a contract call on it, so money goes in
  // only once that contract exists and answers to this wallet.
  if (!derived.onChainOwner) {
    return refuse("reserve_not_deployed", "activate the reserve before saving into it");
  }
  if (normalizeHex(derived.onChainOwner) !== normalizeHex(derived.wallet)) {
    return refuse("owner_mismatch", "reserve owner is not this wallet");
  }

  if (!authorized) return refuse("no_authorized_rule");
  if (normalizeHex(authorized.wallet) !== normalizeHex(derived.wallet)) {
    return refuse("wallet_mismatch", "the signed rule belongs to another wallet");
  }
  if (authorized.chainId !== input.chainId) {
    return refuse("chain_mismatch", "the signed rule is for another chain");
  }
  if (!authorized.rule.enabled) return refuse("rule_disabled");

  // A quote computed under any rule but the one signed on record is not a
  // quote the user's signature covers, narrower or not.
  const quotedVersion = parseIntegerString(quote.ruleVersion);
  if (quotedVersion === undefined || quotedVersion !== BigInt(authorized.version)) {
    return refuse(
      "rule_stale",
      `holding version ${authorized.version}, quote computed with ${quote.ruleVersion}`
    );
  }

  // Eligibility comes from what the agent executed. The API's label has to
  // agree with it, but a relabelled send must not borrow a sell rule.
  if (!input.executedType) {
    return refuse("type_unverifiable", "cannot classify the executed transaction");
  }
  if (quote.txType !== input.executedType) {
    return refuse("type_mismatch", `executed a ${input.executedType}, quote says ${quote.txType}`);
  }
  if (!authorized.rule.types.includes(input.executedType)) {
    return refuse("ineligible_type", `${input.executedType} is not in the signed rule`);
  }

  if (normalizeHex(quote.token) !== normalizeHex(input.pinnedFundingToken)) {
    return refuse("unsupported_token", "not the pinned funding token");
  }

  const amount = parseIntegerString(quote.amount);
  if (amount === undefined) return refuse("amount_malformed", "amount is not a decimal integer");
  const usd = parseIntegerString(quote.allocUsdMicros);
  if (usd === undefined) {
    return refuse("amount_malformed", "allocUsdMicros is not a decimal integer");
  }
  const stocks = quote.stocks;
  const offeredBuy = stocks?.buy;
  const stocksBps = splitOf(authorized.rule).stocksBps;
  if (offeredBuy !== undefined && stocksBps === 0n) {
    return refuse("buy_not_in_rule", "the signed rule puts nothing into stocks");
  }
  const buyAmountIn = offeredBuy === undefined ? 0n : parseIntegerString(offeredBuy.amountIn);
  if (buyAmountIn === undefined) {
    return refuse("amount_malformed", "stocks.buy.amountIn is not a decimal integer");
  }
  if (offeredBuy !== undefined && buyAmountIn === 0n) {
    return refuse("amount_malformed", "a buy of zero is not a buy");
  }
  if (amount === 0n && buyAmountIn === 0n) return refuse("amount_malformed", "a save of zero is not a save");

  // The pinned funding token is a 6-decimal stablecoin and micro-dollars are
  // 6-decimal too, so at par these two fields are the same integer. That makes
  // them corroborate each other: inflating the transfer without inflating the
  // stated dollar amount, or the reverse, no longer passes.
  if (input.pinnedFundingDecimals === 6 && amount + buyAmountIn !== usd) {
    return refuse("amount_inconsistent", "token amount and stated dollar value disagree");
  }

  if (stocks !== undefined) {
    const shareOfSave = parseIntegerString(stocks.shareOfSave);
    const waitingBefore = parseIntegerString(stocks.waitingBefore);
    const waitingAfter = parseIntegerString(stocks.waitingAfter);
    if (shareOfSave === undefined || waitingBefore === undefined || waitingAfter === undefined) {
      return refuse("amount_malformed", "stocks ledger fields are not decimal integers");
    }
    if (input.stocksAuthorization === undefined) {
      return refuse("stocks_balance_unverifiable", "no independently reconciled stocks balance is on record");
    }
    const signedShare = (usd * stocksBps) / BPS_DENOMINATOR;
    if (shareOfSave !== signedShare) {
      return refuse("amount_inconsistent", "the quote's stocks share differs from the signed split");
    }
    if (waitingBefore !== input.stocksAuthorization.waitingBefore) {
      return refuse("amount_inconsistent", "the quote's carry-forward differs from the durable save records");
    }
    const authorisedStocks = waitingBefore + signedShare;
    if (buyAmountIn > authorisedStocks) {
      return refuse("amount_exceeds_rule", "the buy exceeds this save's signed share and reconciled carry-forward");
    }
    if (waitingAfter !== authorisedStocks - buyAmountIn) {
      return refuse("amount_inconsistent", "the quote's remaining stocks balance is not reconciled");
    }
  }

  if (usd > MAX_SAVE_USD_MICROS) {
    return refuse("amount_exceeds_ceiling", "above the ceiling pinned in the skill");
  }

  // The rule is the authority on how much this transaction may save.
  if (authorized.rule.mode === "fixed") {
    // Exactly reproducible with no price source at all, so there is no reason
    // to accept anything else.
    if (usd !== authorized.rule.fixedUsdMicros) {
      return refuse(
        "amount_exceeds_rule",
        `signed rule is a fixed ${authorized.rule.fixedUsdMicros}, quote says ${usd}`
      );
    }
  } else {
    const tradeValue = valueTrade(evidence);
    if (isRefusal(tradeValue)) return tradeValue;

    // Rounded down by the backend, so at most this. Not an equality check,
    // because the agent's leg and the backend's valuation can round apart.
    const ceiling = applyBasisPoints(tradeValue, authorized.rule.rateBps);
    if (usd > ceiling) {
      return refuse(
        "amount_exceeds_rule",
        `${authorized.rule.rateBps} bps of ${tradeValue} is at most ${ceiling}, quote says ${usd}`
      );
    }
  }

  // Last, because it is about this attempt rather than about the quote.
  if (input.execution) {
    return refuse("duplicate_execution", `already ${input.execution.state} for this transaction`);
  }

  return {
    kind: "accept",
    token: normalizeHex(quote.token),
    amount,
    to: normalizeHex(quote.to),
    usdMicros: usd as UsdMicros,
    buyAmountIn,
    amountWithoutBuy: amount + buyAmountIn,
  };
}

/**
 * Base units as the human-readable decimal string a transfer API expects.
 *
 * Bankr's `/wallet/transfer` takes `"100"` to mean 100 USDC, while every amount
 * STAQ checks is an integer of base units. Passing `"10000"` through unchanged
 * asks for 10,000 USDC where $0.01 was meant, so the conversion happens here,
 * once, with string arithmetic and no float anywhere near it.
 */
export function formatTokenAmount(baseUnits: bigint, decimals: number): string {
  if (baseUnits < 0n) throw new Error("negative amount");
  if (!Number.isInteger(decimals) || decimals < 0) throw new Error("bad decimals");
  if (decimals === 0) return baseUnits.toString();

  const digits = baseUnits.toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, -decimals);
  const fraction = digits.slice(-decimals).replace(/0+$/, "");
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

/** The inverse, strict: a plain decimal with at most `decimals` places, or undefined. */
export function parseTokenAmount(value: string, decimals: number): bigint | undefined {
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(value);
  if (!match) return undefined;
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) return undefined;
  return BigInt(`${match[1]}${fraction.padEnd(decimals, "0")}`);
}

/** The exact body for Bankr's `POST /wallet/transfer`, and nothing the agent fills in itself. */
export interface SaveTransferRequest {
  readonly tokenAddress: string;
  readonly recipientAddress: string;
  readonly amount: string;
  readonly isNativeToken: false;
  readonly chain: "base";
}

/**
 * Turn an accepted save into the transfer request, refusing if the conversion
 * does not survive a round trip back to the base units the gate checked.
 */
export function buildSaveTransfer(
  accepted: AcceptedSave,
  decimals: number
): SaveTransferRequest | Refusal {
  if (accepted.amount === 0n) return refuse("amount_malformed", "a transfer of zero is not a save");
  const amount = formatTokenAmount(accepted.amount, decimals);
  if (parseTokenAmount(amount, decimals) !== accepted.amount) {
    return refuse("amount_inconsistent", "transfer amount does not round-trip to the checked amount");
  }
  return {
    tokenAddress: accepted.token,
    recipientAddress: accepted.to,
    amount,
    isNativeToken: false,
    chain: "base",
  };
}

/** What the API currently says the rule is. Evidence, like everything else. */
export interface ReportedRule {
  readonly rule: Rule;
  readonly version: number;
}

/**
 * Reconcile the rule on record with the one the API reports.
 *
 * One asymmetry decides every case: **the API may narrow what the agent is
 * authorised to do, and may never widen it.** Being told to do less needs no
 * signature, so a pause or a lower rate can be adopted immediately, and a stale
 * copy must never keep saving after the user has stopped it. Being told to do
 * more is a claim about a signature that is not on record, so it is refused.
 *
 * A version ahead of the one held is refused even when the terms look narrower
 * or identical: the agent does not hold the message the user signed for it, and
 * the point of holding the rule locally is that the signature is what authorises
 * the save.
 */
export function reconcileRule(
  held: AuthorizedRule,
  reported: ReportedRule | undefined
): AuthorizedRule | Refusal {
  // Nothing reported for a wallet that has a rule on record is narrower, not
  // wider, so it is honoured rather than ignored.
  if (!reported) return refuse("no_authorized_rule", "the API reports no rule for this wallet");

  // A pause wins whatever the versions say. This is the case that matters most:
  // a user who has stopped saving has stopped saving.
  if (!reported.rule.enabled) {
    return refuse("rule_disabled", "the API reports this rule paused");
  }

  if (reported.rule.mode !== held.rule.mode) {
    return refuse("rule_stale", "the reported rule is a different mode from the one on record");
  }

  const widerTypes = reported.rule.types.filter((type) => !held.rule.types.includes(type));
  if (widerTypes.length > 0) {
    return refuse("rule_widened", `reported rule adds ${widerTypes.join(",")}`);
  }

  if (reported.rule.mode === "percent" && held.rule.mode === "percent") {
    if (reported.rule.rateBps > held.rule.rateBps) {
      return refuse("rule_widened", "reported rate is higher than the signed one");
    }
  }
  if (reported.rule.mode === "fixed" && held.rule.mode === "fixed") {
    if (reported.rule.fixedUsdMicros > held.rule.fixedUsdMicros) {
      return refuse("rule_widened", "reported amount is larger than the signed one");
    }
  }

  if (reported.version > held.version) {
    return refuse("rule_stale", `holding version ${held.version}, API reports ${reported.version}`);
  }

  // Narrower or identical, and no newer version outstanding: act on the
  // narrower of the two.
  return { ...held, rule: reported.rule };
}

/** One call the API asked the agent to make. Strings, as they arrive. */
export interface UntrustedStep {
  readonly to: string;
  readonly data: string;
  readonly value: string;
}

export interface CheckActivationInput {
  readonly steps: readonly UntrustedStep[];
  /** The hub pinned in the skill file, never one from a response. */
  readonly pinnedHub: string;
  /** The token the agent chose to activate with, from the pinned table. */
  readonly token: string;
  /** `keccak256(chainId, wallet)`, as the activation response states it. */
  readonly ref: string;
}

/**
 * Activation is exactly two calls, and the agent knows every argument of both,
 * so both are reproducible byte for byte.
 *
 * This is what stops `to = USDC, value = 0` carrying `transfer(attacker, all)`
 * instead of an approval. The destination is right in both cases; the calldata
 * is not.
 */
export function checkActivationSteps(input: CheckActivationInput): Refusal | undefined {
  if (input.steps.length !== 2) {
    return refuse("wrong_step_count", `activation is two steps, got ${input.steps.length}`);
  }

  const [approveStep, allocateStep] = input.steps as [UntrustedStep, UntrustedStep];

  for (const step of input.steps) {
    if (parseIntegerString(step.value) !== 0n) {
      return refuse("value_not_zero", "no STAQ step ever carries native value");
    }
  }

  if (normalizeHex(approveStep.to) !== normalizeHex(input.token)) {
    return refuse("calldata_unexpected", "the approval is not addressed to the token");
  }
  // One base unit, never more, and never unlimited. The allocate spends it.
  if (normalizeHex(approveStep.data) !== normalizeHex(encodeApprove(input.pinnedHub, 1n))) {
    return refuse("calldata_unexpected", "step 1 is not approve(pinnedHub, 1)");
  }

  if (normalizeHex(allocateStep.to) !== normalizeHex(input.pinnedHub)) {
    return refuse("calldata_unexpected", "the allocation is not addressed to the pinned hub");
  }
  if (
    normalizeHex(allocateStep.data) !== normalizeHex(encodeAllocate(input.token, 1n, input.ref))
  ) {
    return refuse("calldata_unexpected", "step 2 is not allocate(token, 1, ref)");
  }

  return undefined;
}

export interface CheckClaimInput {
  readonly instruction: UntrustedStep;
  /** The reserve the agent derived from the pinned hub, not one from a response. */
  readonly derivedReserve: string;
  /** Which of the three claim shapes the user actually asked for. */
  readonly expected:
    | { readonly shape: "claim"; readonly token: string; readonly amount: bigint }
    | { readonly shape: "claimAll"; readonly tokens: readonly string[] }
    | { readonly shape: "redeemAndClaim"; readonly vault: string; readonly token: string };
}

/**
 * A claim is one call to the user's own reserve, and the agent knows which one
 * it asked for, so it can rebuild it.
 *
 * The case this exists for: `investInVault(allowedVault, amount)` is addressed
 * to the right reserve, carries zero value, is allowed by `onlyOwnerOrOperator`,
 * and is signed by the owner quite happily. It is simply not a claim. Nothing
 * short of comparing the calldata distinguishes it.
 */
export function checkClaimInstruction(input: CheckClaimInput): Refusal | undefined {
  const { instruction, expected } = input;

  if (parseIntegerString(instruction.value) !== 0n) {
    return refuse("value_not_zero", "a claim never carries native value");
  }

  if (normalizeHex(instruction.to) !== normalizeHex(input.derivedReserve)) {
    return refuse("reserve_mismatch", "the call is not addressed to the derived reserve");
  }

  const wanted =
    expected.shape === "claim"
      ? encodeClaim(expected.token, expected.amount)
      : expected.shape === "claimAll"
        ? encodeClaimAll(expected.tokens)
        : encodeRedeemAndClaim(expected.vault, expected.token);

  const actual = normalizeHex(instruction.data);
  if (actual !== normalizeHex(wanted)) {
    const selector = actual.slice(0, 10);
    const detail =
      selector === SELECTORS.investInVault
        ? "this is investInVault, not a claim"
        : `expected ${expected.shape}`;
    return refuse("calldata_unexpected", detail);
  }

  return undefined;
}
