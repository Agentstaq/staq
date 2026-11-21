import {
  applyBasisPoints,
  BPS_DENOMINATOR,
  isDust,
  USD_MICROS_PER_DOLLAR,
  type BasisPoints,
  type UsdMicros,
} from "./money.ts";
import { skip, type Skip } from "./result.ts";

export type RuleMode = "percent" | "fixed";
export const TX_TYPES = ["buy", "sell", "send"] as const;
export type TxType = (typeof TX_TYPES)[number];

/**
 * A savings rule, exactly as the user signed it.
 *
 * The two modes are represented as a discriminated union rather than one object
 * with optional fields, so "percent rule with no rate" is unrepresentable
 * instead of being a runtime `!` assertion.
 */
export interface RuleSplit {
  readonly morphoBps: BasisPoints;
  readonly stocksBps: BasisPoints;
}

export const ALL_MORPHO: RuleSplit = { morphoBps: BPS_DENOMINATOR, stocksBps: 0n };

export type Rule =
  | { mode: "percent"; enabled: boolean; rateBps: BasisPoints; types: readonly TxType[]; split?: RuleSplit }
  | { mode: "fixed"; enabled: boolean; fixedUsdMicros: UsdMicros; types: readonly TxType[]; split?: RuleSplit };

export function splitOf(rule: Rule): RuleSplit {
  return rule.split ?? ALL_MORPHO;
}

/** Bounds from the spec. A rule outside these is rejected at write time. */
export const RULE_BOUNDS = {
  minFixedUsdMicros: 10_000n, // $0.01
  maxFixedUsdMicros: 1_000n * USD_MICROS_PER_DOLLAR, // $1,000
  minRateBps: 1n, // 0.01%
  maxRateBps: 5_000n, // 50%
  /** Above this the skill must take a second explicit confirmation. */
  confirmationRateBps: 2_500n, // 25%
} as const;

export function validateRule(rule: Rule): Skip | undefined {
  if (rule.types.length === 0) return skip("rule_out_of_bounds", "types must not be empty");

  const unknown = rule.types.filter((type) => !TX_TYPES.includes(type));
  if (unknown.length > 0) return skip("rule_out_of_bounds", "unknown tx type");

  if (rule.mode === "percent") {
    if (rule.rateBps < RULE_BOUNDS.minRateBps || rule.rateBps > RULE_BOUNDS.maxRateBps) {
      return skip("rule_out_of_bounds", "rate outside 0.01%-50%");
    }
  } else {
    if (
      rule.fixedUsdMicros < RULE_BOUNDS.minFixedUsdMicros ||
      rule.fixedUsdMicros > RULE_BOUNDS.maxFixedUsdMicros
    ) {
      return skip("rule_out_of_bounds", "fixed amount outside $0.01-$1,000");
    }
  }

  const { morphoBps, stocksBps } = splitOf(rule);
  if (morphoBps < 0n || stocksBps < 0n || morphoBps + stocksBps !== BPS_DENOMINATOR) {
    return skip("rule_out_of_bounds", "split must add up to 100%");
  }

  return undefined;
}

export function requiresSecondConfirmation(rule: Rule): boolean {
  return rule.mode === "percent" && rule.rateBps > RULE_BOUNDS.confirmationRateBps;
}

/**
 * How much USD this transaction should save, or why it should not.
 *
 * Pure: the same rule, type and value always produce the same answer, which is
 * what makes a quote reproducible from its audit row.
 */
export function evaluateRule(
  rule: Rule,
  txType: TxType,
  valueUsdMicros: UsdMicros
): UsdMicros | Skip {
  if (!rule.enabled) return skip("disabled");
  if (!rule.types.includes(txType)) return skip("ineligible_type");

  const bounds = validateRule(rule);
  if (bounds) return bounds;

  const amount =
    rule.mode === "fixed"
      ? rule.fixedUsdMicros
      : applyBasisPoints(valueUsdMicros, rule.rateBps);

  if (isDust(amount)) return skip("dust");

  return amount;
}
