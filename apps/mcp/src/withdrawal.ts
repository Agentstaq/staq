import type { Savings } from "./chain.ts";

const BPS = 10_000n;

export function feeOnAll(savings: Savings): bigint {
  const gain = savings.vaultValue - savings.principal;
  return gain > 0n ? (gain * savings.feeBps) / BPS : 0n;
}

export const earningNet = (savings: Savings): bigint => savings.vaultValue - feeOnAll(savings);

export const totalUsdc = (savings: Savings): bigint => savings.idleUsdc + earningNet(savings);

export function grossFor(net: bigint, savings: Savings): bigint {
  const allNet = earningNet(savings);
  if (allNet === 0n) return 0n;
  const gross = (net * savings.vaultValue + allNet - 1n) / allNet;
  return gross + 2n > savings.vaultValue ? savings.vaultValue : gross + 2n;
}

export function availableNow(savings: Savings): bigint {
  if (savings.vaultValue === 0n || savings.vaultLiquid + 1n >= savings.vaultValue) return totalUsdc(savings);
  return savings.idleUsdc + (savings.vaultLiquid * earningNet(savings)) / savings.vaultValue;
}
