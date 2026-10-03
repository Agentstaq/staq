import { isAddressEqual, type Address, type Hex } from "viem";
import type { BaseClient } from "@staq/chains";
import { isSkip, skip, type Skip } from "@staq/core";
import { parseRuleMessage, type RuleMessage } from "./message.ts";
import { parseActionMessage, type ActionKind, type ActionMessage } from "./actionMessage.ts";
import { parseSaveClaimMessage, type SaveClaimMessage } from "./saveMessage.ts";

/**
 * Signature verification.
 *
 * Uses the public client's `verifyMessage` rather than recovering an address
 * from the signature. Recovery only works for EOAs; a Bankr smart account signs
 * via ERC-1271, and one that has not been deployed yet signs via ERC-6492.
 * Recover-only verification rejects both, which would lock smart-account users
 * out of changing their own rule.
 */

export const MAX_MESSAGE_AGE_MS = 5 * 60 * 1_000;

export interface VerifiedRuleUpdate {
  readonly parsed: RuleMessage;
  readonly signature: Hex;
}

export async function verifyRuleUpdate(input: {
  client: BaseClient;
  pathWallet: Address;
  message: string;
  signature: Hex;
  now?: Date;
}): Promise<VerifiedRuleUpdate | Skip> {
  const parsed = parseRuleMessage(input.message);
  if (isSkip(parsed)) return parsed;

  // The wallet in the signed message must be the wallet in the path. Without
  // this, a valid signature over someone else's message could be replayed
  // against a different account.
  if (!isAddressEqual(parsed.wallet, input.pathWallet)) {
    return skip("invalid_request", "message wallet does not match the path");
  }

  const now = input.now ?? new Date();
  const age = now.getTime() - parsed.issuedAt.getTime();
  if (age > MAX_MESSAGE_AGE_MS) return skip("invalid_request", "message expired");
  // A little clock skew is normal; a message from the future is not.
  if (age < -60_000) return skip("invalid_request", "message issued in the future");

  let valid: boolean;
  try {
    valid = await input.client.verifyMessage({
      address: parsed.wallet,
      message: input.message,
      signature: input.signature,
    });
  } catch {
    // An RPC failure is not a valid signature. Fail closed.
    return skip("invalid_request", "signature could not be verified");
  }

  if (!valid) return skip("invalid_request", "invalid signature");

  return { parsed, signature: input.signature };
}


/**
 * Verify a one-off action authorisation (claim, yield).
 *
 * Same signature rules as a rule update, but bound to the action kind so a
 * signature for one action cannot be presented to another. The caller is
 * responsible for consuming the nonce, which is what stops the same
 * authorisation being replayed tomorrow.
 */
export async function verifyActionMessage(input: {
  client: BaseClient;
  pathWallet: Address;
  kind: ActionKind;
  message: string;
  signature: Hex;
  now?: Date;
}): Promise<ActionMessage | Skip> {
  const parsed = parseActionMessage(input.message, input.kind);
  if (isSkip(parsed)) return parsed;

  if (!isAddressEqual(parsed.wallet, input.pathWallet)) {
    return skip("invalid_request", "message wallet does not match the path");
  }

  const now = input.now ?? new Date();
  const age = now.getTime() - parsed.issuedAt.getTime();
  if (age > MAX_MESSAGE_AGE_MS) return skip("invalid_request", "message expired");
  if (age < -60_000) return skip("invalid_request", "message issued in the future");

  let valid: boolean;
  try {
    valid = await input.client.verifyMessage({
      address: parsed.wallet,
      message: input.message,
      signature: input.signature,
    });
  } catch {
    return skip("invalid_request", "signature could not be verified");
  }

  if (!valid) return skip("invalid_request", "invalid signature");

  return parsed;
}

/**
 * Verify a save claim. Same signature and freshness rules as the other
 * messages; the source transaction, not a nonce, is what makes it single-use.
 */
export async function verifySaveClaim(input: {
  client: BaseClient;
  pathWallet: Address;
  message: string;
  signature: Hex;
  now?: Date;
}): Promise<SaveClaimMessage | Skip> {
  const parsed = parseSaveClaimMessage(input.message);
  if (isSkip(parsed)) return parsed;

  if (!isAddressEqual(parsed.wallet, input.pathWallet)) {
    return skip("invalid_request", "message wallet does not match the path");
  }

  const now = input.now ?? new Date();
  const age = now.getTime() - parsed.issuedAt.getTime();
  if (age > MAX_MESSAGE_AGE_MS) return skip("invalid_request", "message expired");
  if (age < -60_000) return skip("invalid_request", "message issued in the future");

  let valid: boolean;
  try {
    valid = await input.client.verifyMessage({
      address: parsed.wallet,
      message: input.message,
      signature: input.signature,
    });
  } catch {
    return skip("invalid_request", "signature could not be verified");
  }

  if (!valid) return skip("invalid_request", "invalid signature");

  return parsed;
}
