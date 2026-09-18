import { StaqApi, type QuoteAllocate } from "./staqApi.ts";

/**
 * The hot path: run after a transaction the agent executed and saw succeed.
 *
 * This function decides nothing about money. It reports the transaction, and if
 * the API says to save, it hands back exactly one transfer for the agent's
 * wallet tooling to execute. It does not sign, does not retry, and does not
 * speak to the user.
 */

export interface SaveContext {
  readonly apiUrl: string;
  readonly wallet: string;
  readonly chainId: number;
  /** The reserve address recorded when STAQ was enabled. */
  readonly knownReserve: string;
  /** Only when the user actually said what they were doing. */
  readonly intent?: "buy" | "sell" | "send";
}

export interface TransferInstruction {
  readonly token: string;
  readonly to: string;
  /** Base units, as a decimal string. */
  readonly amount: string;
}

export type SaveOutcome =
  | { kind: "transfer"; instruction: TransferInstruction; ref: string }
  | { kind: "skip"; reason: string }
  | { kind: "halt"; reason: string; tellUser: string };

export async function prepareSave(
  txHash: string,
  context: SaveContext
): Promise<SaveOutcome> {
  let quote;
  try {
    const api = new StaqApi(context.apiUrl);
    quote = await api.quote({
      chainId: context.chainId,
      txHash,
      wallet: context.wallet,
      ...(context.intent === undefined ? {} : { intent: context.intent }),
    });
  } catch {
    // Fail closed. An unreachable API means no save, not a guessed one, and
    // nothing is owed later.
    return { kind: "skip", reason: "api_unavailable" };
  }

  if (quote.decision === "skip") return { kind: "skip", reason: quote.reason };

  const mismatch = checkDestination(quote, context.knownReserve);
  if (mismatch) return mismatch;

  if (BigInt(quote.amount) <= 0n) return { kind: "skip", reason: "zero_amount" };

  return {
    kind: "transfer",
    ref: quote.ref,
    instruction: { token: quote.token, to: quote.to, amount: quote.amount },
  };
}

/**
 * The one check the agent performs on its own.
 *
 * The reserve address was recorded when the user enabled STAQ. If a quote comes
 * back pointing somewhere else, that is either a compromised API or a bug, and
 * either way the correct response is to stop and involve the user rather than
 * to send funds to the new address.
 */
function checkDestination(
  quote: QuoteAllocate,
  knownReserve: string
): SaveOutcome | undefined {
  if (quote.to.toLowerCase() === knownReserve.toLowerCase()) return undefined;

  return {
    kind: "halt",
    reason: "reserve_mismatch",
    tellUser:
      "STAQ returned a savings address that does not match your reserve, so I stopped and saved nothing. " +
      "Please check your STAQ setup before trading again.",
  };
}
