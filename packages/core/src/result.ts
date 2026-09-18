/**
 * Every step of the allocation pipeline returns a value or a typed Skip.
 * Nothing throws a string, nothing returns a bare null: a skip always carries a
 * stable machine-readable reason that the agent and the audit log both record.
 */

export const SKIP_REASONS = [
  "tx_failed",
  "tx_pending",
  "not_wallet_tx",
  "unsupported_chain",
  "staq_tx",
  "unpriceable",
  "disabled",
  "ineligible_type",
  "dust",
  "insufficient_balance",
  "no_rule",
  "rule_out_of_bounds",
  "invalid_request",
] as const;

export type SkipReason = (typeof SKIP_REASONS)[number];

export interface Skip {
  readonly kind: "skip";
  readonly reason: SkipReason;
  /** Optional operator-facing detail. Never contains secrets or provider URLs. */
  readonly detail?: string;
}

export function skip(reason: SkipReason, detail?: string): Skip {
  return detail === undefined ? { kind: "skip", reason } : { kind: "skip", reason, detail };
}

export function isSkip(value: unknown): value is Skip {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "skip"
  );
}
