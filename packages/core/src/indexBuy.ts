import { skip, type Skip } from "./result.ts";
import type { TokenBaseUnits } from "./money.ts";

export const INDEX_FEE_PIPS = 1_000_000n;
export const INDEX_MIN_BUY_VALUE_E18 = 10n ** 18n;
export const INDEX_MIN_LEG_VALUE_E18 = 25n * 10n ** 16n;
const USDC_BASE_UNITS = 1_000_000n;

export interface IndexFeeRates {
  readonly bankrPips: bigint;
  readonly creatorPips: bigint;
  readonly holderPips: bigint;
}

export interface IndexBuyTerms {
  readonly activeTokens: number;
  readonly feeRates: IndexFeeRates;
  readonly usdcPriceE18: bigint;
}

const feeTakenFromSpendPips = (rates: IndexFeeRates): bigint => rates.bankrPips + rates.creatorPips;

const ceilDiv = (numerator: bigint, denominator: bigint): bigint => (numerator + denominator - 1n) / denominator;

export function indexMinimumValueE18(activeTokens: number): bigint {
  const legs = BigInt(activeTokens) * INDEX_MIN_LEG_VALUE_E18;
  return legs > INDEX_MIN_BUY_VALUE_E18 ? legs : INDEX_MIN_BUY_VALUE_E18;
}

export function indexBuyValueE18(spend: TokenBaseUnits, terms: IndexBuyTerms): bigint {
  const fee = (spend * feeTakenFromSpendPips(terms.feeRates)) / INDEX_FEE_PIPS;
  return ((spend - fee) * terms.usdcPriceE18) / USDC_BASE_UNITS;
}

export function minimumIndexBuy(terms: IndexBuyTerms): TokenBaseUnits | Skip {
  const keptPips = INDEX_FEE_PIPS - feeTakenFromSpendPips(terms.feeRates);
  if (terms.usdcPriceE18 <= 0n || keptPips <= 0n) {
    return skip("unpriceable", "no spend can reach the index's minimum buy");
  }
  const netNeeded = ceilDiv(indexMinimumValueE18(terms.activeTokens) * USDC_BASE_UNITS, terms.usdcPriceE18);
  return ((netNeeded - 1n) * INDEX_FEE_PIPS) / keptPips + 1n;
}
