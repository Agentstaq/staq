import type { Hash } from "viem";

export type Receipt = { readonly status: "success" | "reverted" };

const EVERY_MS = 1_000;
const GIVE_UP_AFTER_MS = 60_000;

export async function confirmed(
  read: (hash: Hash) => Promise<Receipt>,
  hash: Hash,
  clock = { now: () => Date.now(), pause: (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms)) }
): Promise<Receipt["status"] | "unknown"> {
  const deadline = clock.now() + GIVE_UP_AFTER_MS;
  while (clock.now() < deadline) {
    const receipt = await read(hash).catch(() => undefined);
    if (receipt !== undefined) return receipt.status;
    await clock.pause(EVERY_MS);
  }
  return "unknown";
}
