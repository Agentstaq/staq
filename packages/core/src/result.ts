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
  // The reserve address holds funds but its contract is not deployed. The
  // address is a CREATE2 prediction and the clone is created by the first
  // allocate() from the owner, so a reserve funded only by plain transfers
  // has no code. Calls to it succeed and do nothing, which is why this is a
  // distinct reason and not folded into "dust" or "no_rule".
  "not_deployed",
  "rule_out_of_bounds",
  "invalid_request",
  // The operator's policy refused the transaction (allowlist, daily cap, or
  // an action id that was already signed). Nothing was sent.
  "policy_refused",
  // The operator tried to sign or broadcast and that failed. Nothing is
  // assumed to have been sent; the cause is in the server log.
  "operator_failed",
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
