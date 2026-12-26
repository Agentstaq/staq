export const RETRYABLE_SKIPS: readonly string[] = [
  "tx_pending",
  "unpriceable",
  "insufficient_balance",
  "not_deployed",
  "not_wallet_tx",
];

export const SKIPS_LISTED_AGAIN: readonly string[] = RETRYABLE_SKIPS.filter((reason) => reason !== "not_wallet_tx");
