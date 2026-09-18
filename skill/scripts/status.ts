import { StaqApi } from "./staqApi.ts";

/**
 * "How much have I STAQ'd?"
 *
 * A pure read: no signature, no key, nothing moves. It works whether or not the
 * user has ever claimed, and it is the answer to give whenever they ask, rather
 * than reporting each save as it happens. Saves are silent by design.
 */

export interface StatusInput {
  readonly apiUrl: string;
  readonly wallet: string;
}

export interface StaqStatus {
  readonly reserve: string;
  readonly balances: { token: string; amount: string }[];
  readonly lifetimeSavedUsd: string;
  readonly allocationCount: number;
}

export async function getStatus(input: StatusInput): Promise<StaqStatus | { error: string }> {
  try {
    const api = new StaqApi(input.apiUrl);
    const summary = (await api.summary(input.wallet)) as {
      reserve: string;
      balances: { token: string; amount: string }[];
      lifetimeAllocatedUsdMicros: string;
      allocations: unknown[];
    };

    return {
      reserve: summary.reserve,
      balances: summary.balances,
      lifetimeSavedUsd: formatUsd(BigInt(summary.lifetimeAllocatedUsdMicros)),
      allocationCount: summary.allocations.length,
    };
  } catch {
    // Say what is true rather than reporting zero: a reachability problem is
    // not the same as having saved nothing, and the difference matters to a
    // user deciding whether something has gone wrong.
    return { error: "I could not reach STAQ just now, so I cannot show your savings." };
  }
}

/** Micro-dollars to a display string. Formatting happens here, at the edge, only. */
function formatUsd(usdMicros: bigint): string {
  const dollars = usdMicros / 1_000_000n;
  const cents = (usdMicros % 1_000_000n) / 10_000n;
  return `$${dollars}.${cents.toString().padStart(2, "0")}`;
}
