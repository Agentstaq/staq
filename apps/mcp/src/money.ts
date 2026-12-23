import { formatTokenAmount, USD_DECIMALS } from "@staq/core";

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
