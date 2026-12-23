import { formatTokenAmount } from "./gate.ts";
import { USD_DECIMALS } from "./money.ts";

const CENT = 10_000n;

export function usd(micros: bigint): string {
  if (micros > 0n && micros < CENT) return `$${formatTokenAmount(micros, USD_DECIMALS)}`;
  return roundedUsd(micros);
}

export function roundedUsd(micros: bigint): string {
  const cents = micros / CENT;
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${whole}.${(cents % 100n).toString().padStart(2, "0")}`;
}
