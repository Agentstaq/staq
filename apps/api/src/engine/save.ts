import type { Address, Hash } from "viem";
import type { TxType } from "@staq/core";
import type { QuoteDecision } from "./quote.ts";

/**
 * One call per save: quote the source transaction, and if it allocates, take
 * the claim on it.
 *
 * The agent used to quote, then claim, as two round trips after every trade.
 * Each is a visible tool call, so folding them together is most of what makes
 * a save feel automatic. Nothing about the checks changes: the quote is the
 * same first-writer-wins decision `/v1/quotes` returns, and the claim is the
 * same single INSERT. A skip claims nothing, so a trade that saves nothing
 * leaves no row behind to block anyone.
 */

export interface SaveRequest {
  readonly wallet: Address;
  readonly sourceTxHash: Hash;
  readonly claimant: string;
  readonly intent?: TxType;
}

/** A quote as the route returns it: the decision plus where it would go. */
export type RoutedQuote =
  | (QuoteDecision & { readonly decision: "skip" })
  | (QuoteDecision & { readonly decision: "allocate"; readonly to: Address });

export interface SaveDeps {
  readonly chainId: number;
  quote(request: { wallet: Address; txHash: Hash; intent?: TxType }): Promise<RoutedQuote>;
  claimSave(input: {
    chainId: number;
    sourceTx: Hash;
    wallet: Address;
    claimant: string;
  }): Promise<"won" | "taken">;
}

export type SaveOutcome =
  | { readonly kind: "skip"; readonly quote: RoutedQuote }
  | { readonly kind: "claimed"; readonly quote: RoutedQuote }
  | { readonly kind: "taken" };

export async function takeSave(request: SaveRequest, deps: SaveDeps): Promise<SaveOutcome> {
  const quoted = await deps.quote({
    wallet: request.wallet,
    txHash: request.sourceTxHash,
    ...(request.intent === undefined ? {} : { intent: request.intent }),
  });

  if (quoted.decision === "skip") return { kind: "skip", quote: quoted };

  const outcome = await deps.claimSave({
    chainId: deps.chainId,
    sourceTx: request.sourceTxHash,
    wallet: request.wallet,
    claimant: request.claimant,
  });

  return outcome === "won" ? { kind: "claimed", quote: quoted } : { kind: "taken" };
}
