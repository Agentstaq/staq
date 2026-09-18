import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isSkip, type Skip } from "./result.ts";
import {
  evaluateRule,
  requiresSecondConfirmation,
  RULE_BOUNDS,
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
