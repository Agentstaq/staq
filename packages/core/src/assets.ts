import { skip, type Skip } from "./result.ts";
import type { TokenBaseUnits, UsdMicros } from "./money.ts";

/**
 * Asset selection.
 *
 * The rule the spec fixes: one source transaction produces at most one
 * allocation, funded by a single asset. No splitting across assets, no swapping
 * and no bridging, because each of those turns a save into a trade the user did
 * not ask for.
 */

export interface AssetSpec {
  readonly symbol: string;
  readonly address: string;
  readonly decimals: number;
  /** True for assets priced at par inside the peg band. */
  readonly isStable: boolean;
  /** True for the chain's native currency, which must keep a gas buffer. */
  readonly isNative: boolean;
}

export interface AssetCandidate {
  readonly asset: AssetSpec;
  /** The wallet's balance, in the asset's base units. */
  readonly balance: TokenBaseUnits;
  /** The allocation converted into this asset's base units. */
  readonly required: TokenBaseUnits;
}

export interface SelectedAsset {
  readonly asset: AssetSpec;
  readonly amount: TokenBaseUnits;
}

/**
 * Pick the first candidate, in priority order, whose balance covers the full
 * amount. Native currency must additionally leave `minGasBuffer` behind, so a
 * save can never strand the user without gas to make the next transaction.
 */
export function selectAsset(
  candidates: readonly AssetCandidate[],
  minGasBuffer: TokenBaseUnits
): SelectedAsset | Skip {
  for (const candidate of candidates) {
    if (candidate.required <= 0n) continue;

    const needed = candidate.asset.isNative
      ? candidate.required + minGasBuffer
      : candidate.required;

    if (candidate.balance >= needed) {
      return { asset: candidate.asset, amount: candidate.required };
    }
  }

  return skip("insufficient_balance");
}

/** Sanity bound: an allocation may never exceed the value of the trade itself. */
export function exceedsTradeValue(allocation: UsdMicros, tradeValue: UsdMicros): boolean {
  return allocation > tradeValue;
}
