import { getAddress, isAddress, type Address, type Hash } from "viem";
import { skip, type Skip } from "@staq/core";

/**
 * Signed claim on one save, taken before the transfer is broadcast.
 *
 * Two workers handling the same successful trade can both find no local record
 * and both transfer, because a plain USDC transfer carries no replay key. The
 * claim is what picks a single winner: a unique row per (chain, source
 * transaction), inserted once. Only the worker holding it transfers.
 *
 * Signed by the wallet so nobody else can take the claim first and quietly
 * stop a user's saves. No nonce, because the source transaction already makes
 * the claim single-use, and a replay can only tell the original signer what it
 * already knows. `Claimant` is a random value the worker picks and keeps, so it
 * can retry after a dropped response and still be recognised as the holder.
 */

const HEADER = "STAQ save v1";

export interface SaveClaimMessage {
  readonly wallet: Address;
  readonly sourceTxHash: Hash;
  readonly claimant: string;
  readonly issuedAt: Date;
}

export function formatSaveClaimMessage(input: SaveClaimMessage): string {
  return [
    HEADER,
    `Wallet: ${input.wallet}`,
    "Chain: 8453",
    `Source: ${input.sourceTxHash}`,
    `Claimant: ${input.claimant}`,
    `Issued: ${input.issuedAt.toISOString()}`,
  ].join("\n");
}

const LINE_PATTERN = /^([A-Za-z]+): (.+)$/;

export function parseSaveClaimMessage(message: string): SaveClaimMessage | Skip {
  const lines = message.split("\n");
  if (lines[0] !== HEADER) return skip("invalid_request", "message is not a save claim");

  const fields = new Map<string, string>();
  for (const line of lines.slice(1)) {
    const match = LINE_PATTERN.exec(line);
    if (!match) return skip("invalid_request", "malformed line");

    const [, key, value] = match as unknown as [string, string, string];
    if (fields.has(key)) return skip("invalid_request", "duplicate field");
    fields.set(key, value);
  }

  for (const key of ["Wallet", "Chain", "Source", "Claimant", "Issued"]) {
    if (!fields.has(key)) return skip("invalid_request", `missing field ${key}`);
  }

  const walletRaw = fields.get("Wallet")!;
  if (!isAddress(walletRaw, { strict: false })) return skip("invalid_request", "bad wallet");

  if (fields.get("Chain") !== "8453") return skip("unsupported_chain");

  const source = fields.get("Source")!;
  if (!/^0x[0-9a-fA-F]{64}$/.test(source)) return skip("invalid_request", "bad source transaction");

  const claimant = fields.get("Claimant")!;
  if (!/^[0-9a-f]{32}$/.test(claimant)) return skip("invalid_request", "bad claimant");

  const issuedAt = new Date(fields.get("Issued")!);
  if (Number.isNaN(issuedAt.getTime())) return skip("invalid_request", "bad issued timestamp");

  return { wallet: getAddress(walletRaw.toLowerCase()), sourceTxHash: source.toLowerCase() as Hash, claimant, issuedAt };
}
