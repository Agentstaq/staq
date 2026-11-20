import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isSkip, type Skip } from "./result.ts";
import {
  ALL_MORPHO,
  evaluateRule,
  requiresSecondConfirmation,
  RULE_BOUNDS,
  splitOf,
  validateRule,
  type Rule,
} from "./rules.ts";

const percent = (rateBps: bigint): Rule => ({
  mode: "percent",
  enabled: true,
  rateBps,
  types: ["buy", "sell", "send"],
});

test("a percent rule takes its share of the trade value", () => {
  const result = evaluateRule(percent(1_000n), "buy", 200_000_000n);
  assert.equal(result, 20_000_000n); // $20 of a $200 buy
});

test("a fixed rule ignores the trade value", () => {
  const rule: Rule = { mode: "fixed", enabled: true, fixedUsdMicros: 1_000_000n, types: ["send"] };
  assert.equal(evaluateRule(rule, "send", 5_000_000n), 1_000_000n);
  assert.equal(evaluateRule(rule, "send", 900_000_000n), 1_000_000n);
});

test("a disabled rule skips before anything else is considered", () => {
  const result = evaluateRule({ ...percent(1_000n), enabled: false }, "buy", 200_000_000n);
  assert.equal((result as Skip).reason, "disabled");
});

test("a transaction type outside the rule is skipped", () => {
  const rule: Rule = { mode: "percent", enabled: true, rateBps: 1_000n, types: ["buy"] };
  assert.equal((evaluateRule(rule, "send", 200_000_000n) as Skip).reason, "ineligible_type");
});

test("an allocation below a cent is dust, not a transaction", () => {
  // 0.01% of $0.50 is $0.00005
  const result = evaluateRule(percent(1n), "buy", 500_000n);
  assert.ok(isSkip(result));
  assert.equal((result as Skip).reason, "dust");
});

test("rule bounds reject rates outside the spec", () => {
  assert.equal(validateRule(percent(0n))?.reason, "rule_out_of_bounds");
  assert.equal(validateRule(percent(RULE_BOUNDS.maxRateBps + 1n))?.reason, "rule_out_of_bounds");
  assert.equal(validateRule(percent(RULE_BOUNDS.maxRateBps)), undefined);
  assert.equal(validateRule(percent(RULE_BOUNDS.minRateBps)), undefined);
});

test("rule bounds reject fixed amounts outside the spec", () => {
  const fixed = (amount: bigint): Rule => ({
    mode: "fixed",
    enabled: true,
    fixedUsdMicros: amount,
    types: ["buy"],
  });
  assert.equal(validateRule(fixed(9_999n))?.reason, "rule_out_of_bounds");
  assert.equal(validateRule(fixed(RULE_BOUNDS.maxFixedUsdMicros + 1n))?.reason, "rule_out_of_bounds");
  assert.equal(validateRule(fixed(RULE_BOUNDS.maxFixedUsdMicros)), undefined);
});

test("an empty type list is not a valid rule", () => {
  assert.equal(validateRule({ ...percent(1_000n), types: [] })?.reason, "rule_out_of_bounds");
});

test("an out-of-bounds rule is refused at evaluation too, not only at write time", () => {
  // Defense in depth: a rule that reached the database before a bounds change
  // must not be applied just because it is stored.
  const result = evaluateRule(percent(9_000n), "buy", 200_000_000n);
  assert.equal((result as Skip).reason, "rule_out_of_bounds");
});

test("rates above 25% need a second confirmation", () => {
  assert.equal(requiresSecondConfirmation(percent(2_500n)), false);
  assert.equal(requiresSecondConfirmation(percent(2_501n)), true);
});

test("a rule that names no split saves everything to Morpho", () => {
  assert.deepEqual(splitOf(percent(1_000n)), { morphoBps: 10_000n, stocksBps: 0n });
  assert.equal(validateRule(percent(1_000n)), undefined);
});

test("a split that adds up to 100% is valid, including all stocks and all Morpho", () => {
  for (const [morphoBps, stocksBps] of [[5_000n, 5_000n], [0n, 10_000n], [10_000n, 0n], [7_500n, 2_500n]] as const) {
    const rule = { ...percent(1_000n), split: { morphoBps, stocksBps } };
    assert.equal(validateRule(rule), undefined, `refused morpho=${morphoBps},stocks=${stocksBps}`);
    assert.deepEqual(splitOf(rule), { morphoBps, stocksBps });
  }
});

test("a split that does not add up to exactly 100% is out of bounds", () => {
  for (const [morphoBps, stocksBps] of [[5_000n, 4_999n], [5_000n, 5_001n], [0n, 0n], [-1n, 10_001n], [10_001n, -1n]] as const) {
    const result = validateRule({ ...percent(1_000n), split: { morphoBps, stocksBps } }) as Skip;
    assert.equal(result.reason, "rule_out_of_bounds", `accepted morpho=${morphoBps},stocks=${stocksBps}`);
  }
});

test("a split never changes how much is saved, only where it goes", () => {
  const split = { ...percent(1_000n), split: { morphoBps: 5_000n, stocksBps: 5_000n } };
  assert.equal(evaluateRule(split, "buy", 200_000_000n), evaluateRule(percent(1_000n), "buy", 200_000_000n));
  assert.deepEqual(ALL_MORPHO, { morphoBps: 10_000n, stocksBps: 0n });
});
