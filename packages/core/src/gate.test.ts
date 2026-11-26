import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  buildSaveTransfer,
  checkActivationSteps,
  checkClaimInstruction,
  checkSave,
  encodeAllocate,
  encodeApprove,
  encodeClaim,
  encodeClaimAll,
  encodeRedeemAndClaim,
  formatTokenAmount,
  isRefusal,
  MAX_SAVE_USD_MICROS,
  parseTokenAmount,
  QUIET_REFUSALS,
  reconcileRule,
  type AuthorizedRule,
  type DerivedReserve,
  type ExecutionRecord,
  type StocksAuthorization,
  type TradeEvidence,
  type UntrustedQuote,
  type UntrustedIndexBuy,
} from "./gate.ts";
import type { UsdMicros } from "./money.ts";
import type { Rule, TxType } from "./rules.ts";

const WALLET = "0xee478415cc7a4576E6E03150223044127Eb4D6B2";
const HUB = "0xBAd52264820F196258728ddBd2B6eE9076042b5A";
const RESERVE = "0xE03b26B45C42730D11a947784271085F351b6326";
const ATTACKER = "0x00000000000000000000000000000000DeadBeef";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDT = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2";
const VAULT = "0xeE8F4eC5672F09119b96Ab6fB59C27E1b7e44b61";
const REF = "0x1111111111111111111111111111111111111111111111111111111111111111";
const CHAIN_ID = 8453;

const TRANSFER_SELECTOR = "0xa9059cbb"; // transfer(address,uint256)

/** An activated reserve: code exists and `owner()` reads back as the wallet. */
const derived: DerivedReserve = {
  wallet: WALLET,
  chainId: CHAIN_ID,
  hub: HUB,
  reserve: RESERVE,
  onChainOwner: WALLET,
};

function authorized(rule: Rule, version = 1): AuthorizedRule {
  return { rule, version, wallet: WALLET, chainId: CHAIN_ID };
}

const fixedOneDollar: Rule = {
  mode: "fixed",
  enabled: true,
  fixedUsdMicros: 1_000_000n as UsdMicros,
  types: ["buy", "sell", "send"],
};

const tenPercent: Rule = {
  mode: "percent",
  enabled: true,
  rateBps: 1_000n,
  types: ["buy", "sell", "send"],
};

/** A $20 save on a $200 trade: the shape the fork test proved end to end. */
function quote(overrides: Partial<UntrustedQuote> = {}): UntrustedQuote {
  return {
    decision: "allocate",
    ref: REF,
    token: USDC,
    amount: "20000000",
    to: RESERVE,
    txType: "buy",
    allocUsdMicros: "20000000",
    ruleVersion: "1",
    ...overrides,
  };
}

function save(overrides: {
  quote?: UntrustedQuote;
  derived?: DerivedReserve;
  authorized?: AuthorizedRule | undefined;
  evidence?: TradeEvidence;
  executedType?: TxType | undefined;
  execution?: ExecutionRecord | undefined;
  stocksAuthorization?: StocksAuthorization;
}) {
  return checkSave({
    quote: overrides.quote ?? quote(),
    derived: overrides.derived ?? derived,
    authorized: "authorized" in overrides ? overrides.authorized : authorized(tenPercent),
    pinnedFundingToken: USDC,
    pinnedFundingDecimals: 6,
    evidence: overrides.evidence ?? { kind: "stable_leg", usdMicros: 200_000_000n as UsdMicros },
    executedType: "executedType" in overrides ? overrides.executedType : "buy",
    execution: overrides.execution,
    stocksAuthorization: overrides.stocksAuthorization,
    chainId: CHAIN_ID,
  });
}

function reasonOf(result: unknown): string {
  assert.ok(isRefusal(result), `expected a refusal, got ${JSON.stringify(result)}`);
  return result.reason;
}

// ---------------------------------------------------------------------------
// The encoders, pinned against `cast calldata` output.
//
// These literals were produced by foundry, not by the code under test, so a
// mistake in the hand-rolled encoding shows up here rather than silently
// travelling into the skill's instructions.
// ---------------------------------------------------------------------------

test("encodeApprove matches cast calldata", () => {
  assert.equal(
    encodeApprove(HUB, 1n).toLowerCase(),
    "0x095ea7b3000000000000000000000000bad52264820f196258728ddbd2b6ee9076042b5a0000000000000000000000000000000000000000000000000000000000000001"
  );
});

test("encodeAllocate matches cast calldata", () => {
  assert.equal(
    encodeAllocate(USDC, 1n, REF).toLowerCase(),
    "0x55be7f73000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda0291300000000000000000000000000000000000000000000000000000000000000011111111111111111111111111111111111111111111111111111111111111111"
  );
});

test("encodeClaim matches cast calldata", () => {
  assert.equal(
    encodeClaim(USDC, 1_000_000n).toLowerCase(),
    "0xaad3ec96000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda0291300000000000000000000000000000000000000000000000000000000000f4240"
  );
});

test("encodeClaimAll matches cast calldata, offset and length included", () => {
  assert.equal(
    encodeClaimAll([USDC, USDT]).toLowerCase(),
    "0x1e2de0d100000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000002000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913000000000000000000000000fde4c96c8593536e31f229ea8f37b2ada2699bb2"
  );
});

test("encodeRedeemAndClaim matches cast calldata", () => {
  assert.equal(
    encodeRedeemAndClaim(VAULT, USDC).toLowerCase(),
    "0x096c2224000000000000000000000000ee8f4ec5672f09119b96ab6fb59c27e1b7e44b61000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913"
  );
});

// ---------------------------------------------------------------------------
// The four counterexamples from the review of PR 728. Each one passed every
// check the skill documented at the time.
// ---------------------------------------------------------------------------

test("counterexample: a poisoned reserve address is refused", () => {
  // The original hole. The enable response supplied the address, the agent
  // recorded it, and later quotes supplied the same address, so comparing the
  // two always agreed. Deriving from the pinned hub is what makes the
  // comparison mean anything: here the API says the attacker, the chain says
  // the reserve, and they differ.
  const result = save({ quote: quote({ to: ATTACKER }) });
  assert.equal(reasonOf(result), "reserve_mismatch");
});

test("counterexample: a poisoned address agreeing with itself is still refused", () => {
  // The sharper version: both the stored address and the quote say the
  // attacker, which is what a compromised API would produce. Without an
  // independent derivation there is nothing left to catch it, so the gate
  // refuses to act on a reserve that was never derived on chain.
  const undeclared: DerivedReserve = { ...derived, reserve: "" };
  const result = save({ derived: undeclared, quote: quote({ to: ATTACKER }) });
  assert.equal(reasonOf(result), "reserve_not_derived");
});

test("counterexample: a $1 rule answered with a $1,000 quote is refused", () => {
  // Destination correct, token correct, decision correct. Only the amount is
  // wrong, and nothing in the old hot path looked at it.
  const result = save({
    authorized: authorized(fixedOneDollar),
    quote: quote({ amount: "1000000000", allocUsdMicros: "1000000000" }),
  });
  assert.equal(reasonOf(result), "amount_exceeds_rule");
});

test("counterexample: transfer substituted for approve is refused", () => {
  // `to` is the token and `value` is zero, exactly as a real approval, so a
  // destination check passes it. The calldata is a transfer to the attacker.
  const poisoned = `${TRANSFER_SELECTOR}${ATTACKER.slice(2).toLowerCase().padStart(64, "0")}${(10n ** 12n).toString(16).padStart(64, "0")}`;
  const refusal = checkActivationSteps({
    steps: [
      { to: USDC, data: poisoned, value: "0" },
      { to: HUB, data: encodeAllocate(USDC, 1n, REF), value: "0" },
    ],
    pinnedHub: HUB,
    token: USDC,
    ref: REF,
  });
  assert.equal(reasonOf(refusal), "calldata_unexpected");
});

test("counterexample: investInVault substituted for a claim is refused, and named", () => {
  // Addressed to the right reserve, zero value, and the owner's own signature
  // authorises it, because investInVault is onlyOwnerOrOperator. It simply is
  // not what the user asked for.
  const refusal = checkClaimInstruction({
    instruction: {
      to: RESERVE,
      data: "0x355ad3af000000000000000000000000ee8f4ec5672f09119b96ab6fb59c27e1b7e44b6100000000000000000000000000000000000000000000000000000000000f4240",
      value: "0",
    },
    derivedReserve: RESERVE,
    expected: { shape: "redeemAndClaim", vault: VAULT, token: USDC },
  });
  assert.equal(reasonOf(refusal), "calldata_unexpected");
  assert.ok(
    isRefusal(refusal) && refusal.detail?.includes("investInVault"),
    "the refusal should name what it actually was"
  );
});

// ---------------------------------------------------------------------------
// Duplicate and recovered executions.
// ---------------------------------------------------------------------------

test("a source transaction with any execution record is never saved twice", () => {
  // `ref` makes the quote idempotent, not the money. A plain transfer carries
  // no ref, so the hub's replay guard is never reached on the save path.
  for (const state of ["attempted", "pending", "confirmed", "failed"] as const) {
    const result = save({
      execution: { chainId: CHAIN_ID, wallet: WALLET, sourceTxHash: REF, state },
    });
    assert.equal(reasonOf(result), "duplicate_execution", `state ${state} must refuse`);
  }
});

// ---------------------------------------------------------------------------
// Valuation evidence for percent rules.
// ---------------------------------------------------------------------------

test("a percent rule with no valuation evidence fails closed", () => {
  const result = save({ evidence: { kind: "none" } });
  assert.equal(reasonOf(result), "amount_unverifiable");
});

test("a percent rule is bounded by the leg the agent itself traded", () => {
  // $200 stablecoin leg at 10% is $20. A quote for $30 is refused even though
  // it is well under the pinned ceiling and under the rule's own maximum.
  const result = save({ quote: quote({ amount: "30000000", allocUsdMicros: "30000000" }) });
  assert.equal(reasonOf(result), "amount_exceeds_rule");
});

test("a stale Chainlink answer is not evidence", () => {
  const stale: TradeEvidence = {
    kind: "chainlink",
    amountWei: 10n ** 18n,
    priceAnswer: 400_000_000_000n, // $4,000, 8 decimals
    priceDecimals: 8,
    roundId: 10n,
    answeredInRound: 10n,
    updatedAt: 1_000n,
    nowSeconds: 1_000n + 1_201n, // one second past the heartbeat
    maxFeedAgeSeconds: 1_200n,
  };
  const result = save({ evidence: stale });
  assert.equal(reasonOf(result), "amount_unverifiable");
});

test("a fresh Chainlink answer values an ETH leg, and bounds the save", () => {
  const fresh = {
    kind: "chainlink" as const,
    amountWei: 10n ** 18n, // 1 ETH
    priceAnswer: 400_000_000_000n, // $4,000
    priceDecimals: 8,
    roundId: 10n,
    answeredInRound: 10n,
    updatedAt: 1_000n,
    nowSeconds: 1_100n,
    maxFeedAgeSeconds: 1_200n,
  };
  // 10% of $4,000 is $400, so $400 is acceptable and $400.000001 is not.
  const ok = save({
    evidence: fresh,
    quote: quote({ amount: "400000000", allocUsdMicros: "400000000" }),
  });
  assert.equal(ok.kind, "accept");

  const tooMuch = save({
    evidence: fresh,
    quote: quote({ amount: "400000001", allocUsdMicros: "400000001" }),
  });
  assert.equal(reasonOf(tooMuch), "amount_exceeds_rule");
});

test("an incomplete or unanswered round is not evidence", () => {
  const base = {
    kind: "chainlink" as const,
    amountWei: 10n ** 18n,
    priceAnswer: 400_000_000_000n,
    priceDecimals: 8,
    roundId: 10n,
    answeredInRound: 10n,
    updatedAt: 1_000n,
    nowSeconds: 1_100n,
    maxFeedAgeSeconds: 1_200n,
  };
  assert.equal(reasonOf(save({ evidence: { ...base, updatedAt: 0n } })), "amount_unverifiable");
  assert.equal(reasonOf(save({ evidence: { ...base, answeredInRound: 9n } })), "amount_unverifiable");
  assert.equal(reasonOf(save({ evidence: { ...base, priceAnswer: 0n } })), "amount_unverifiable");
});

// ---------------------------------------------------------------------------
// Parsing. Every field arrives as a string and is parsed, never trusted.
// ---------------------------------------------------------------------------

test("an amount that is not a canonical decimal integer is refused", () => {
  for (const amount of ["1e9", "1.0", "+1", "0x10", " 20000000", "020000000", "", "-1"]) {
    const result = save({ quote: quote({ amount, allocUsdMicros: amount }) });
    assert.equal(reasonOf(result), "amount_malformed", `"${amount}" must be refused`);
  }
});

test("a transfer amount and a stated dollar value that disagree are refused", () => {
  // At par, 6-decimal USDC base units and micro-dollars are the same integer,
  // so the two fields corroborate each other and neither can be inflated alone.
  const result = save({ quote: quote({ amount: "200000000", allocUsdMicros: "20000000" }) });
  assert.equal(reasonOf(result), "amount_inconsistent");
});

test("a save above the pinned ceiling is refused whatever the rule says", () => {
  const big = (MAX_SAVE_USD_MICROS + 1n).toString();
  const result = save({
    authorized: authorized({ ...tenPercent, rateBps: 5_000n }),
    evidence: { kind: "stable_leg", usdMicros: 10_000_000_000n as UsdMicros },
    quote: quote({ amount: big, allocUsdMicros: big }),
  });
  assert.equal(reasonOf(result), "amount_exceeds_ceiling");
});

test("a token that is not the pinned funding asset is refused", () => {
  const result = save({ quote: quote({ token: USDT }) });
  assert.equal(reasonOf(result), "unsupported_token");
});

// ---------------------------------------------------------------------------
// The rule is the authority.
// ---------------------------------------------------------------------------

test("no persisted rule means no save, whatever the API says", () => {
  const result = save({ authorized: undefined });
  assert.equal(reasonOf(result), "no_authorized_rule");
});

test("a paused rule refuses an allocation the API still offers", () => {
  const result = save({ authorized: authorized({ ...tenPercent, enabled: false }) });
  assert.equal(reasonOf(result), "rule_disabled");
});

test("a transaction type outside the signed rule is refused", () => {
  const result = save({ authorized: authorized({ ...tenPercent, types: ["sell"] }) });
  assert.equal(reasonOf(result), "ineligible_type");
});

test("counterexample: a send relabelled as a sell does not borrow a sell-only rule", () => {
  // Every other field is valid: fixed $1, sell-only, correct reserve, USDC,
  // amounts agreeing. Only the label is wrong, and the label is the API's.
  const result = save({
    authorized: authorized({ ...fixedOneDollar, types: ["sell"] }),
    evidence: { kind: "none" },
    executedType: "send",
    quote: quote({ txType: "sell", amount: "1000000", allocUsdMicros: "1000000" }),
  });
  assert.equal(reasonOf(result), "type_mismatch");
});

test("a quote computed under a rule version other than the signed one is refused", () => {
  // Ahead means the rule changed elsewhere and this copy is stale; behind
  // means the API is not using what the user signed. Neither is covered.
  assert.equal(reasonOf(save({ quote: quote({ ruleVersion: "2" }) })), "rule_stale");
  assert.equal(reasonOf(save({ authorized: authorized(tenPercent, 2) })), "rule_stale");
  assert.equal(reasonOf(save({ quote: quote({ ruleVersion: "1.0" }) })), "rule_stale");
});

test("only a missing valuation is a quiet refusal; a mismatch never is", () => {
  assert.ok(QUIET_REFUSALS.includes(reasonOf(save({ evidence: { kind: "none" } })) as never));
  for (const loud of ["reserve_mismatch", "amount_exceeds_rule", "type_mismatch", "rule_stale"]) {
    assert.ok(!QUIET_REFUSALS.includes(loud as never), loud);
  }
});

test("a transaction the agent cannot classify itself fails closed", () => {
  const result = save({ executedType: undefined });
  assert.equal(reasonOf(result), "type_unverifiable");
});

test("a rule signed by another wallet cannot authorise this one", () => {
  const other: AuthorizedRule = { ...authorized(tenPercent), wallet: ATTACKER };
  const result = save({ authorized: other });
  assert.equal(reasonOf(result), "wallet_mismatch");
});

// ---------------------------------------------------------------------------
// Stale rules. The API may narrow what the agent may do, never widen it.
// ---------------------------------------------------------------------------

test("a pause reported by the API wins over an enabled copy", () => {
  // The case that matters most: a user who stopped saving has stopped saving,
  // and a stale local copy must not keep going.
  const result = reconcileRule(authorized(tenPercent), {
    rule: { ...tenPercent, enabled: false },
    version: 2,
  });
  assert.equal(reasonOf(result), "rule_disabled");
});

test("a lower reported rate is adopted without a new signature", () => {
  // Being told to do less needs no signature, so this narrows rather than
  // refusing, and the save that follows is bounded by the smaller rate.
  const result = reconcileRule(authorized(tenPercent), {
    rule: { ...tenPercent, rateBps: 500n },
    version: 1,
  });
  assert.ok(!isRefusal(result));
  if (isRefusal(result)) return;
  assert.equal(result.rule.mode === "percent" && result.rule.rateBps, 500n);
});

test("a higher reported rate is refused, not adopted", () => {
  const result = reconcileRule(authorized(tenPercent), {
    rule: { ...tenPercent, rateBps: 5_000n },
    version: 1,
  });
  assert.equal(reasonOf(result), "rule_widened");
});

test("reported types beyond the signed ones are refused", () => {
  const result = reconcileRule(authorized({ ...tenPercent, types: ["buy"] }), {
    rule: { ...tenPercent, types: ["buy", "sell", "send"] },
    version: 1,
  });
  assert.equal(reasonOf(result), "rule_widened");
});

test("fewer reported types are adopted", () => {
  const result = reconcileRule(authorized(tenPercent), {
    rule: { ...tenPercent, types: ["sell"] },
    version: 1,
  });
  assert.ok(!isRefusal(result));
  if (isRefusal(result)) return;
  assert.deepEqual(result.rule.types, ["sell"]);
});

test("a version ahead of the signed copy is refused even on identical terms", () => {
  // The terms look the same, but the agent does not hold the message the user
  // signed for that version, and the signature is what authorises the save.
  const result = reconcileRule(authorized(tenPercent, 1), { rule: tenPercent, version: 2 });
  assert.equal(reasonOf(result), "rule_stale");
});

test("no rule reported for a wallet that has one on record is refused", () => {
  const result = reconcileRule(authorized(tenPercent), undefined);
  assert.equal(reasonOf(result), "no_authorized_rule");
});

test("a reported change of mode is treated as stale, not reconciled", () => {
  const result = reconcileRule(authorized(tenPercent), { rule: fixedOneDollar, version: 1 });
  assert.equal(reasonOf(result), "rule_stale");
});

test("a deployed reserve owned by someone else is refused", () => {
  const result = save({ derived: { ...derived, onChainOwner: ATTACKER } });
  assert.equal(reasonOf(result), "owner_mismatch");
});

test("an undeployed reserve receives nothing until it is activated", () => {
  // A plain transfer deploys nothing, so funding first would park money behind
  // a contract that does not exist yet. Activation comes first, so a way out
  // exists before anything goes in. No code means no `owner()` to read, so the
  // key is absent rather than set to undefined.
  const undeployed: DerivedReserve = {
    wallet: WALLET,
    chainId: CHAIN_ID,
    hub: HUB,
    reserve: RESERVE,
  };
  const result = save({ derived: undeployed });
  assert.equal(reasonOf(result), "reserve_not_deployed");
});

// ---------------------------------------------------------------------------
// The transfer boundary. Bankr's /wallet/transfer takes "100" to mean 100 USDC.
// ---------------------------------------------------------------------------

test("counterexample: a $0.01 save is sent as 0.01, never as 10000", () => {
  const result = save({
    authorized: authorized({ ...fixedOneDollar, fixedUsdMicros: 10_000n as UsdMicros }),
    evidence: { kind: "none" },
    quote: quote({ amount: "10000", allocUsdMicros: "10000" }),
  });
  assert.equal(result.kind, "accept");
  if (result.kind !== "accept") return;

  const request = buildSaveTransfer(result, 6);
  assert.deepEqual(request, {
    tokenAddress: USDC.toLowerCase(),
    recipientAddress: RESERVE.toLowerCase(),
    amount: "0.01",
    isNativeToken: false,
    chain: "base",
  });
});

test("base units format to the human amount and back without a float", () => {
  const cases: [bigint, string][] = [
    [1n, "0.000001"],
    [10_000n, "0.01"],
    [124_288n, "0.124288"],
    [1_000_000n, "1"],
    [20_000_000n, "20"],
    [1_000_000_000n, "1000"],
    [1_234_567_891n, "1234.567891"],
    [0n, "0"],
  ];
  for (const [units, human] of cases) {
    assert.equal(formatTokenAmount(units, 6), human);
    assert.equal(parseTokenAmount(human, 6), units);
  }
});

test("a human amount with more places than the token has, or any other shape, does not parse", () => {
  for (const bad of ["0.0000001", "1e6", "-1", "01", ".5", "1.", "0x10", " 1", "1,000"]) {
    assert.equal(parseTokenAmount(bad, 6), undefined, bad);
  }
});

// ---------------------------------------------------------------------------
// The happy path, and the activation and claim shapes that should pass.
// ---------------------------------------------------------------------------

test("a correct $20 save on a $200 trade is accepted", () => {
  const result = save({});
  assert.equal(result.kind, "accept");
  if (result.kind !== "accept") return;
  assert.equal(result.amount, 20_000_000n);
  assert.equal(result.usdMicros, 20_000_000n);
  assert.equal(result.to, RESERVE.toLowerCase());
  assert.equal(result.token, USDC.toLowerCase());
});

test("a fixed rule matched exactly is accepted with no price source at all", () => {
  const result = save({
    authorized: authorized(fixedOneDollar),
    evidence: { kind: "none" },
    quote: quote({ amount: "1000000", allocUsdMicros: "1000000" }),
  });
  assert.equal(result.kind, "accept");
});

test("the real activation pair passes", () => {
  const refusal = checkActivationSteps({
    steps: [
      { to: USDC, data: encodeApprove(HUB, 1n), value: "0" },
      { to: HUB, data: encodeAllocate(USDC, 1n, REF), value: "0" },
    ],
    pinnedHub: HUB,
    token: USDC,
    ref: REF,
  });
  assert.equal(refusal, undefined);
});

test("an approval for more than one base unit is refused", () => {
  const refusal = checkActivationSteps({
    steps: [
      { to: USDC, data: encodeApprove(HUB, 2n), value: "0" },
      { to: HUB, data: encodeAllocate(USDC, 1n, REF), value: "0" },
    ],
    pinnedHub: HUB,
    token: USDC,
    ref: REF,
  });
  assert.equal(reasonOf(refusal), "calldata_unexpected");
});

test("an extra activation step is refused rather than ignored", () => {
  const refusal = checkActivationSteps({
    steps: [
      { to: USDC, data: encodeApprove(HUB, 1n), value: "0" },
      { to: HUB, data: encodeAllocate(USDC, 1n, REF), value: "0" },
      { to: USDC, data: encodeApprove(ATTACKER, 10n ** 12n), value: "0" },
    ],
    pinnedHub: HUB,
    token: USDC,
    ref: REF,
  });
  assert.equal(reasonOf(refusal), "wrong_step_count");
});

test("a step carrying native value is refused in any flow", () => {
  const refusal = checkActivationSteps({
    steps: [
      { to: USDC, data: encodeApprove(HUB, 1n), value: "1" },
      { to: HUB, data: encodeAllocate(USDC, 1n, REF), value: "0" },
    ],
    pinnedHub: HUB,
    token: USDC,
    ref: REF,
  });
  assert.equal(reasonOf(refusal), "value_not_zero");
});

test("an allocation pointed at a hub that is not the pinned one is refused", () => {
  const refusal = checkActivationSteps({
    steps: [
      { to: USDC, data: encodeApprove(HUB, 1n), value: "0" },
      { to: ATTACKER, data: encodeAllocate(USDC, 1n, REF), value: "0" },
    ],
    pinnedHub: HUB,
    token: USDC,
    ref: REF,
  });
  assert.equal(reasonOf(refusal), "calldata_unexpected");
});

test("each claim shape passes only as the shape the user asked for", () => {
  const redeem = { to: RESERVE, data: encodeRedeemAndClaim(VAULT, USDC), value: "0" };
  assert.equal(
    checkClaimInstruction({
      instruction: redeem,
      derivedReserve: RESERVE,
      expected: { shape: "redeemAndClaim", vault: VAULT, token: USDC },
    }),
    undefined
  );

  // The same call, when the user asked for a plain claim, is not what they asked
  // for. Both are legitimate functions; only one was requested.
  assert.equal(
    reasonOf(
      checkClaimInstruction({
        instruction: redeem,
        derivedReserve: RESERVE,
        expected: { shape: "claim", token: USDC, amount: 1_000_000n },
      })
    ),
    "calldata_unexpected"
  );

  assert.equal(
    checkClaimInstruction({
      instruction: { to: RESERVE, data: encodeClaimAll([USDC, USDT]), value: "0" },
      derivedReserve: RESERVE,
      expected: { shape: "claimAll", tokens: [USDC, USDT] },
    }),
    undefined
  );
});

test("a claim redeeming from a vault that is not the pinned one is refused", () => {
  const refusal = checkClaimInstruction({
    instruction: { to: RESERVE, data: encodeRedeemAndClaim(ATTACKER, USDC), value: "0" },
    derivedReserve: RESERVE,
    expected: { shape: "redeemAndClaim", vault: VAULT, token: USDC },
  });
  assert.equal(reasonOf(refusal), "calldata_unexpected");
});

test("a claim addressed anywhere but the derived reserve is refused", () => {
  const refusal = checkClaimInstruction({
    instruction: { to: ATTACKER, data: encodeRedeemAndClaim(VAULT, USDC), value: "0" },
    derivedReserve: RESERVE,
    expected: { shape: "redeemAndClaim", vault: VAULT, token: USDC },
  });
  assert.equal(reasonOf(refusal), "reserve_mismatch");
});

test("addresses compare regardless of checksum case", () => {
  const result = save({ quote: quote({ to: RESERVE.toUpperCase().replace("0X", "0x") }) });
  assert.equal(result.kind, "accept");
});

function offeredBuy(amountIn: string): UntrustedIndexBuy {
  return {
    index: "0x4A2F6e708868d503fd6401c24Dd13Bb44136591f",
    indexSalt: "0x01a4ad621911ca1c49dadae9d77ec1fe5fd0eada3671ebad0aa27b75fdaf4e34",
    amountIn,
    quotedOut: "1",
    minAmountOut: "1",
    to: "0x6fF5693b99212Da76ad316178A184AB56D299b43",
    data: "0x3593564c",
    value: "0",
    gasLimit: "1",
    deadline: "1",
  };
}

test("counterexample: a buy offered under a rule with no stocks share is refused by the save's own check", () => {
  const result = save({
    quote: quote({
      amount: "10000000",
      stocks: { shareOfSave: "0", waitingBefore: "0", waitingAfter: "0", buy: offeredBuy("10000000") },
    }),
    stocksAuthorization: { waitingBefore: 0n },
  });
  assert.equal(reasonOf(result), "buy_not_in_rule");
});

test("counterexample: a save of zero is never sent as a transfer, even when a buy covers the whole save", () => {
  const halfInStocks: Rule = { ...tenPercent, split: { morphoBps: 5_000n, stocksBps: 5_000n } };
  const result = save({
    authorized: authorized(halfInStocks),
    quote: quote({
      amount: "0",
      stocks: { shareOfSave: "10000000", waitingBefore: "10000000", waitingAfter: "0", buy: offeredBuy("20000000") },
    }),
    stocksAuthorization: { waitingBefore: 10_000_000n },
  });
  assert.equal(result.kind, "accept");
  if (result.kind !== "accept") return;
  assert.equal(reasonOf(buildSaveTransfer(result, 6)), "amount_malformed");
});

test("counterexample: a buy cannot exceed the signed stocks share without reconciled carry-forward", () => {
  const halfInStocks: Rule = { ...tenPercent, split: { morphoBps: 5_000n, stocksBps: 5_000n } };
  const result = save({
    authorized: authorized(halfInStocks),
    quote: quote({
      amount: "0",
      stocks: { shareOfSave: "10000000", waitingBefore: "0", waitingAfter: "0", buy: offeredBuy("20000000") },
    }),
    stocksAuthorization: { waitingBefore: 0n },
  });
  assert.equal(reasonOf(result), "amount_exceeds_rule");
});

test("counterexample: an API-provided carry-forward cannot authorise a larger stock buy", () => {
  const halfInStocks: Rule = { ...tenPercent, split: { morphoBps: 5_000n, stocksBps: 5_000n } };
  const result = save({
    authorized: authorized(halfInStocks),
    quote: quote({
      amount: "0",
      stocks: { shareOfSave: "10000000", waitingBefore: "10000000", waitingAfter: "0", buy: offeredBuy("20000000") },
    }),
    stocksAuthorization: { waitingBefore: 0n },
  });
  assert.equal(reasonOf(result), "amount_inconsistent");
});
