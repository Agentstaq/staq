import { getAddress, isAddress, type Address } from "viem";
import { skip, type Skip } from "@staq/core";

/**
 * Signed authorisation for a one-off reserve action.
 *
 * Separate from the rule message on purpose. A signature is an authorisation
 * for *one specific thing*, and if two different actions accept the same
 * message shape then a signature collected for the harmless one authorises the
 * dangerous one. A user signing "save 15% instead of 10%" must not be
 * producing a token that also moves their money.
 *
 * Each action therefore has its own header line, names the token it applies to,
 * and carries a single-use nonce that is consumed when the action runs.
 */

export const ACTION_KINDS = ["claim", "yield"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

const HEADERS: Record<ActionKind, string> = {
  claim: "STAQ claim v1",
  yield: "STAQ yield v1",
};

export interface ActionMessage {
  readonly kind: ActionKind;
  readonly wallet: Address;
  readonly token: Address;
  readonly nonce: string;
  readonly issuedAt: Date;
}

export function formatActionMessage(input: ActionMessage): string {
  return [
    HEADERS[input.kind],
    `Wallet: ${input.wallet}`,
    "Chain: 8453",
    `Token: ${input.token}`,
    `Nonce: ${input.nonce}`,
    `Issued: ${input.issuedAt.toISOString()}`,
  ].join("\n");
}

const LINE_PATTERN = /^([A-Za-z]+): (.+)$/;

/**
 * Parse an action authorisation.
 *
 * `kind` is supplied by the caller (the route knows which action it is) and the
 * header must match it. That way a claim signature cannot be presented to the
 * yield endpoint, or the other way round.
 */
export function parseActionMessage(message: string, expected: ActionKind): ActionMessage | Skip {
  const lines = message.split("\n");

  if (lines[0] !== HEADERS[expected]) {
    return skip("invalid_request", "message is not an authorisation for this action");
  }

  const fields = new Map<string, string>();
  for (const line of lines.slice(1)) {
    const match = LINE_PATTERN.exec(line);
    if (!match) return skip("invalid_request", "malformed line");

    const [, key, value] = match as unknown as [string, string, string];
    if (fields.has(key)) return skip("invalid_request", "duplicate field");
    fields.set(key, value);
  }

  for (const key of ["Wallet", "Chain", "Token", "Nonce", "Issued"]) {
    if (!fields.has(key)) return skip("invalid_request", `missing field ${key}`);
  }

  const walletRaw = fields.get("Wallet")!;
  if (!isAddress(walletRaw)) return skip("invalid_request", "bad wallet");

  const tokenRaw = fields.get("Token")!;
  if (!isAddress(tokenRaw)) return skip("invalid_request", "bad token");

  if (fields.get("Chain") !== "8453") return skip("unsupported_chain");

  const nonce = fields.get("Nonce")!;
  if (!/^[0-9a-f]{64}$/.test(nonce)) return skip("invalid_request", "bad nonce");

  const issuedAt = new Date(fields.get("Issued")!);
  if (Number.isNaN(issuedAt.getTime())) return skip("invalid_request", "bad issued timestamp");

  return {
    kind: expected,
    wallet: getAddress(walletRaw),
    token: getAddress(tokenRaw),
    nonce,
    issuedAt,
  };
}
