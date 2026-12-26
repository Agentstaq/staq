import type { Address } from "viem";
import type { Call } from "./calls.ts";
import type { Chain } from "./chain.ts";
import { refused, send, type FollowUp, type Reply } from "./reply.ts";

export const NO_GAS =
  "The wallet has no ETH on Base to pay for gas. Unless it covers gas another way, add a few cents of ETH.";

export interface Payer {
  readonly wallet: Address;
  readonly walletEth: bigint;
}

export async function sendChecked(
  chain: Pick<Chain, "simulate">,
  say: string,
  payer: Payer,
  calls: readonly Call[],
  then: FollowUp,
  canBatch = true
): Promise<Reply> {
  const simulated = await chain.simulate(payer.wallet, calls);
  if (simulated.ok) {
    const priced = calls.map((call, index) => ({ ...call, gasUsed: simulated.gasUsed[index] ?? 0n }));
    return send(payer.walletEth === 0n ? `${say} ${NO_GAS}` : say, payer.wallet, priced, then, { canBatch });
  }
  const failed = calls[simulated.failedAt];
  if (failed?.optional === true && calls.length > 1) {
    return sendChecked(chain, say, payer, calls.filter((call) => call !== failed), then, canBatch);
  }
  return refused(
    `I tested this first and it would fail, so there is nothing to send. The step "${failed?.what ?? "unknown"}" said: ${simulated.reason}.`
  );
}
