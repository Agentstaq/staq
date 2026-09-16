export type UsdMicros = bigint;
export type TokenBaseUnits = bigint;
export type BasisPoints = bigint;

export const BPS_DENOMINATOR = 10000n;
export const USD_DECIMALS = 6;
export const USD_MICROS_PER_DOLLAR = 1000000n;

/**
 * Applies a percentage rule to a USD value.
 * @param valueUsdMicros The value in micro-dollars
 * @param rateBps The savings rate in basis points (e.g. 1000n for 10%)
 * @returns The savings amount in micro-dollars, rounded down.
 */
export function applyPercentRule(valueUsdMicros: UsdMicros, rateBps: BasisPoints): UsdMicros {
  return (valueUsdMicros * rateBps) / BPS_DENOMINATOR;
}

/**
 * Converts a USD value to token base units.
 * @param valueUsdMicros The value in micro-dollars
 * @param tokenPriceUsd The price of 1 full token in USD (e.g. 3000 for ETH)
 * @param tokenDecimals The number of decimals the token uses (e.g. 18 for ETH, 6 for USDC)
 * @returns The token amount in base units, rounded down.
 */
export function usdToToken(
  valueUsdMicros: UsdMicros,
  tokenPriceUsd: number, // Using number for price inputs is tricky; the rule says bigint everywhere. Let's fix that.
  tokenDecimals: number
): TokenBaseUnits {
  // Wait, price should come from Chainlink which has its own decimals (e.g., 8).
  throw new Error("Use the chainlink version");
}

/**
 * Converts a USD value to token base units using an integer price feed.
 * @param valueUsdMicros The value in micro-dollars (6 decimals)
 * @param price The integer price from a feed (e.g. Chainlink)
 * @param priceDecimals The decimals of the price feed (e.g. 8 for Chainlink)
 * @param tokenDecimals The decimals of the destination token (e.g. 18 for ETH, 6 for USDC)
 * @returns The token amount in base units, rounded down.
 */
export function convertUsdToTokenBaseUnits(
  valueUsdMicros: UsdMicros,
  price: bigint,
  priceDecimals: number,
  tokenDecimals: number
): TokenBaseUnits {
  // USD is 6 decimals.
  // We want: tokens = (USD / 1e6) / (price / 10^priceDecimals) * 10^tokenDecimals
  // => tokens = (USD * 10^priceDecimals * 10^tokenDecimals) / (price * 1e6)
  // To avoid precision loss, multiply first.
  
  const numerator = valueUsdMicros * (10n ** BigInt(priceDecimals)) * (10n ** BigInt(tokenDecimals));
  const denominator = price * (10n ** BigInt(USD_DECIMALS));
  
  return numerator / denominator;
}

export function isDust(amountUsdMicros: UsdMicros): boolean {
  // Below $0.01 is dust. $0.01 = 10,000 micro-dollars
  return amountUsdMicros < 10000n;
}
