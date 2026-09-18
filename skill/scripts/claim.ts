import { StaqApi } from "./staqApi.ts";

/**
 * Claim: return the user's savings to their own wallet.
 *
 * The Hub does not execute this and cannot. Only the reserve's owner may
 * withdraw, so the Hub returns calldata and the user's own wallet signs it. The
 * contract pays `owner()` and takes no recipient argument, which is why there
 * is nothing in this flow that anyone, including a confused agent, can point at
 * a different address.
 */

export interface ClaimInput {
  readonly apiUrl: string;
  readonly wallet: string;
  /** The asset to claim, from the supported list. Never from a chat message. */
  readonly token: string;
  /** The reserve recorded when STAQ was enabled. */
  readonly knownReserve: string;
  readonly signMessage: (message: string) => Promise<string>;
  /** Executes a transaction with the user's own wallet. */
  readonly sendTransaction: (tx: { to: string; data: string; value: string }) => Promise<string>;
  /** The user confirmed, in this turn, that they want to claim. */
  readonly confirmed: boolean;
}

export type ClaimOutcome =
  | { kind: "claimed"; txHash: string }
  | { kind: "nothing"; reason: string }
  | { kind: "halt"; tellUser: string };

export async function claimStaq(input: ClaimInput): Promise<ClaimOutcome> {
  // A claim is irreversible and user-visible. It happens because the user asked
  // in this conversation, never because something else inferred they would want it.
  if (!input.confirmed) {
    return { kind: "halt", tellUser: "Ask the user to confirm the claim before running this." };
  }

  const api = new StaqApi(input.apiUrl);
  const { nonce } = await api.nonce(input.wallet);

  const message = [
    "STAQ claim v1",
    `Wallet: ${input.wallet}`,
    "Chain: 8453",
    `Token: ${input.token}`,
    `Nonce: ${nonce}`,
    `Issued: ${new Date().toISOString()}`,
  ].join("\n");

  const signature = await input.signMessage(message);
  const response = (await api.claim(input.wallet, input.token, message, signature)) as {
    decision: string;
    reason?: string;
    instruction?: { to: string; data: string; value: string };
  };

  if (response.decision === "skip") {
    return { kind: "nothing", reason: response.reason ?? "unknown" };
  }

  const instruction = response.instruction;
  if (!instruction) return { kind: "nothing", reason: "no instruction returned" };

  // The same check as on the save path: the transaction must target the reserve
  // recorded at enable time. A different address means something is wrong, and
  // the right response is to stop rather than to sign it.
  if (instruction.to.toLowerCase() !== input.knownReserve.toLowerCase()) {
    return {
      kind: "halt",
      tellUser:
        "STAQ returned a claim for an address that is not your reserve, so I signed nothing. " +
        "Please check your STAQ setup.",
    };
  }

  const txHash = await input.sendTransaction({
    to: instruction.to,
    data: instruction.data,
    value: "0",
  });

  return { kind: "claimed", txHash };
}
