import type { Address, Hash } from "viem";
import type { RoutedQuote } from "./save.ts";

/**
 * The catch-up: this wallet's recent trades that should have saved and have not.
 *
 * Bankr closes a swap turn with its own reply, so the save that should follow
 * a trade is often never attempted. A scheduled run asks for this list and
 * saves each entry through the same signed claim as the instant path, so a
 * trade saved both ways is still paid once.
 *
 * Bounded three ways. Nothing before the rule in force was signed, so enabling
 * STAQ never saves retroactively on old trades. Nothing before the caller's own
 * `since`, which it advances after each run. And a fixed number of candidates
 * per call, so one request cannot fan out into hundreds of receipt fetches.
 * Sends are left out: a send that should save is one the user named STAQ in,
 * and that save happens in the same turn or not at all.
 */

export const MAX_LOOKBACK_SECONDS = 7n * 24n * 3600n;
export const MAX_CANDIDATES = 10;

export interface WalletTx {
  readonly txHash: Hash;
  readonly timestamp: bigint;
}

export interface PendingDeps {
  /** Transactions that moved a token in or out of the wallet, newest first. */
  recentTxs(wallet: Address, since: bigint): Promise<WalletTx[]>;
  /** When the rule in force was signed, or undefined with no enabled rule. */
  ruleSince(wallet: Address): Promise<bigint | undefined>;
  /** Which of these source transactions already have a save claim. */
  claimed(txHashes: readonly Hash[]): Promise<Set<string>>;
  quote(request: { wallet: Address; txHash: Hash }): Promise<RoutedQuote>;
  /** Told about a candidate whose quote failed, which the next run retries. */
  onQuoteError?(txHash: Hash, error: unknown): void;
}

export type PendingSave = RoutedQuote & { readonly decision: "allocate"; readonly sourceTxHash: Hash };

export async function findPending(
  request: { wallet: Address; since: bigint; now: bigint },
  deps: PendingDeps
): Promise<PendingSave[]> {
  const ruleSince = await deps.ruleSince(request.wallet);
  if (ruleSince === undefined) return [];

  const floor = request.now - MAX_LOOKBACK_SECONDS;
  const since = [request.since, ruleSince, floor].reduce((a, b) => (a > b ? a : b));

  const seen = new Set<string>();
  const candidates = (await deps.recentTxs(request.wallet, since))
    .filter((tx) => tx.timestamp >= since)
    .filter((tx) => {
      const key = tx.txHash.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_CANDIDATES);

  const claimed = await deps.claimed(candidates.map((tx) => tx.txHash));
  const pending: PendingSave[] = [];

  // Oldest first, so a run that stops part-way has saved in order.
  for (const tx of [...candidates].reverse()) {
    if (claimed.has(tx.txHash.toLowerCase())) continue;
    // One trade that cannot be quoted right now, an RPC hiccup say, must not
    // hide the others. It is left unclaimed, so the next run tries it again.
    let quoted: RoutedQuote;
    try {
      quoted = await deps.quote({ wallet: request.wallet, txHash: tx.txHash });
    } catch (error) {
      deps.onQuoteError?.(tx.txHash, error);
      continue;
    }
    if (quoted.decision !== "allocate" || quoted.txType === "send") continue;
    pending.push({ ...quoted, sourceTxHash: tx.txHash });
  }

  return pending;
}
