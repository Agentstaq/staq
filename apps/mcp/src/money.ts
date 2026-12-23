import { formatTokenAmount, USD_DECIMALS } from "@staq/core";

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

export function percentText(rateBps: bigint): string {
  return `${formatTokenAmount(rateBps, 2)}%`;
}

export function dollarsToMicros(amount: number): bigint | undefined {
  return decimalToUnits(amount, USD_DECIMALS);
}

export function percentToBps(percent: number): bigint | undefined {
  return decimalToUnits(percent, 2);
}

function decimalToUnits(value: number, places: number): bigint | undefined {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(value));
  if (!match) return undefined;
  const fraction = match[2] ?? "";
  if (fraction.length > places) return undefined;
  return BigInt(`${match[1]}${fraction.padEnd(places, "0")}`);
}
