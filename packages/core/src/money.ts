/**
 * Money is integers, end to end.
 *
 * - USD is carried as micro-dollars: 6 decimal places, so $1.00 is 1_000_000n.
 * - Token amounts are carried in the token's own base units.
 * - Rates are basis points: 10_000 bps is 100%.
 *
 * There is no `number` in this file except decimal counts, which are exponents
 * and not quantities. Rounding is always toward the user: an amount taken out
 * of the user's wallet rounds down, never up.
 */

export type UsdMicros = bigint;
export type TokenBaseUnits = bigint;
export type BasisPoints = bigint;

export const USD_DECIMALS = 6;
export const USD_MICROS_PER_DOLLAR = 1_000_000n;
export const BPS_DENOMINATOR = 10_000n;

/** $0.01. Anything smaller is not worth a transaction. */
export const DUST_THRESHOLD_USD_MICROS = 10_000n;

export function pow10(exponent: number): bigint {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 77) {
    throw new RangeError(`pow10 exponent out of range: ${exponent}`);
  }
  return 10n ** BigInt(exponent);
}

/** `value * bps / 10_000`, multiplying before dividing, rounded down. */
export function applyBasisPoints(value: UsdMicros, rateBps: BasisPoints): UsdMicros {
  if (value < 0n) throw new RangeError("applyBasisPoints: negative value");
  if (rateBps < 0n) throw new RangeError("applyBasisPoints: negative rate");
  return (value * rateBps) / BPS_DENOMINATOR;
}

export function isDust(amount: UsdMicros): boolean {
  return amount < DUST_THRESHOLD_USD_MICROS;
}

/**
 * Convert an integer oracle price into a USD value for a token amount.
 *
 *   usdMicros = amount * price * 10^6 / (10^priceDecimals * 10^tokenDecimals)
 *
 * `price` is the raw feed answer (Chainlink ETH/USD is 8 decimals) and is
 * passed with its own decimals rather than being normalised by the caller,
 * because normalising early is where precision gets lost.
 */
export function tokenToUsdMicros(
  amount: TokenBaseUnits,
  price: bigint,
  priceDecimals: number,
  tokenDecimals: number
): UsdMicros {
  if (amount < 0n) throw new RangeError("tokenToUsdMicros: negative amount");
  if (price <= 0n) throw new RangeError("tokenToUsdMicros: non-positive price");
  const numerator = amount * price * pow10(USD_DECIMALS);
  const denominator = pow10(priceDecimals) * pow10(tokenDecimals);
  return numerator / denominator;
}

/**
 * Inverse of `tokenToUsdMicros`, rounded down, so the amount moved out of the
 * user's wallet is never more than the rule asked for.
 */
export function usdMicrosToToken(
  usdMicros: UsdMicros,
  price: bigint,
  priceDecimals: number,
  tokenDecimals: number
): TokenBaseUnits {
  if (usdMicros < 0n) throw new RangeError("usdMicrosToToken: negative value");
  if (price <= 0n) throw new RangeError("usdMicrosToToken: non-positive price");
  const numerator = usdMicros * pow10(priceDecimals) * pow10(tokenDecimals);
  const denominator = price * pow10(USD_DECIMALS);
  return numerator / denominator;
}

/**
 * A stablecoin is worth a dollar only inside its peg band. Outside it, the
 * caller must treat the asset as unpriceable rather than guessing.
 */
export const STABLE_PEG_BAND_BPS = 100n; // ±1%

export function isWithinPegBand(
  price: bigint,
  priceDecimals: number,
  bandBps: BasisPoints = STABLE_PEG_BAND_BPS
): boolean {
  const one = pow10(priceDecimals);
  const tolerance = (one * bandBps) / BPS_DENOMINATOR;
  const delta = price > one ? price - one : one - price;
  return delta <= tolerance;
}

/** Par conversion between a stablecoin's base units and USD micros. */
export function stableToUsdMicros(amount: TokenBaseUnits, tokenDecimals: number): UsdMicros {
  return tokenDecimals >= USD_DECIMALS
    ? amount / pow10(tokenDecimals - USD_DECIMALS)
    : amount * pow10(USD_DECIMALS - tokenDecimals);
}

export function usdMicrosToStable(usdMicros: UsdMicros, tokenDecimals: number): TokenBaseUnits {
  return tokenDecimals >= USD_DECIMALS
    ? usdMicros * pow10(tokenDecimals - USD_DECIMALS)
    : usdMicros / pow10(USD_DECIMALS - tokenDecimals);
}
