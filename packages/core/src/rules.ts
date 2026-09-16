import { applyPercentRule, isDust, UsdMicros, BasisPoints } from "./math";

export type RuleMode = "percent" | "fixed";
export type TxType = "buy" | "sell" | "send";

export interface SavingsRule {
  enabled: boolean;
  mode: RuleMode;
  rateBps?: BasisPoints;
  fixedUsdMicros?: UsdMicros;
  types: TxType[];
}

export type SkipReason = 
  | "tx_failed"
  | "tx_pending"
  | "not_wallet_tx"
  | "unsupported_chain"
  | "staq_tx"
  | "unpriceable"
  | "disabled"
  | "ineligible_type"
  | "dust"
  | "insufficient_balance";

export interface SkipResult {
  kind: "skip";
  reason: SkipReason;
}

export interface AllocateResult {
  kind: "allocate";
  token: string;
  amount: bigint;
  usdValueMicros: UsdMicros;
}

export type QuoteResult = SkipResult | AllocateResult;

export function evaluateRule(
  rule: SavingsRule,
  txType: TxType,
  valueUsdMicros: UsdMicros
): UsdMicros | SkipResult {
  if (!rule.enabled) return { kind: "skip", reason: "disabled" };
  if (!rule.types.includes(txType)) return { kind: "skip", reason: "ineligible_type" };

  let amount: UsdMicros = 0n;

  if (rule.mode === "fixed") {
    if (!rule.fixedUsdMicros) throw new Error("fixedUsdMicros missing");
    amount = rule.fixedUsdMicros;
  } else if (rule.mode === "percent") {
    if (!rule.rateBps) throw new Error("rateBps missing");
    amount = applyPercentRule(valueUsdMicros, rule.rateBps);
  }

  if (isDust(amount)) {
    return { kind: "skip", reason: "dust" };
  }

  return amount;
}
