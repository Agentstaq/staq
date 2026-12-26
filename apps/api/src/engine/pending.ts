import type { Address, Hash } from "viem";
import type { RoutedQuote } from "./save.ts";

export const MAX_LOOKBACK_SECONDS = 24n * 3_600n;
export const MAX_CANDIDATES = 15;

export interface WalletTx {
  readonly txHash: Hash;
  readonly timestamp: bigint;
  readonly sentByWallet: boolean;
}

export interface PendingDeps {
  recentTxs(wallet: Address, since: bigint): Promise<WalletTx[]>;
  ruleSince(wallet: Address): Promise<bigint | undefined>;
  settled(wallet: Address, txHashes: readonly Hash[]): Promise<Set<string>>;
  quote(request: { wallet: Address; txHash: Hash }): Promise<RoutedQuote>;
  savedOnChain(wallet: Address, ref: Hash): Promise<boolean>;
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
  const recent = (await deps.recentTxs(request.wallet, since))
    .filter((tx) => tx.timestamp >= since)
    .filter((tx) => {
      const key = tx.txHash.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  const settled = await deps.settled(request.wallet, recent.map((tx) => tx.txHash));
  const open = recent.filter((tx) => !settled.has(tx.txHash.toLowerCase()));
  const chosen = new Set(
    [...open.filter((tx) => tx.sentByWallet), ...open.filter((tx) => !tx.sentByWallet)].slice(0, MAX_CANDIDATES)
  );
  const candidates = open.filter((tx) => chosen.has(tx));
  const pending: PendingSave[] = [];

  for (const tx of candidates.reverse()) {
    try {
      const quoted = await deps.quote({ wallet: request.wallet, txHash: tx.txHash });
      if (quoted.decision !== "allocate") continue;
      if (await deps.savedOnChain(request.wallet, quoted.ref)) continue;
      pending.push({ ...quoted, sourceTxHash: tx.txHash });
    } catch (error) {
      deps.onQuoteError?.(tx.txHash, error);
    }
  }

  return pending;
}
