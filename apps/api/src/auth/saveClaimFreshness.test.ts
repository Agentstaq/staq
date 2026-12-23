import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isSkip } from "@staq/core";
import type { BaseClient } from "@staq/chains";
import { getAddress, type Hash } from "viem";
import { formatSaveClaimMessage } from "./saveMessage.ts";
import { SAVE_CLAIM_CLOCK_TOLERANCE_MS, verifySaveClaim } from "./verify.ts";

const WALLET = getAddress("0xee478415cc7a4576e6e03150223044127eb4d6b2");
const NOW = new Date("2026-12-23T12:00:00.000Z");
const signedByWallet = { verifyMessage: async () => true } as unknown as BaseClient;

const message = (offsetMs: number) =>
  formatSaveClaimMessage({
    wallet: WALLET,
    sourceTxHash: `0x${"ab".repeat(32)}` as Hash,
    claimant: "a".repeat(32),
    issuedAt: new Date(NOW.getTime() + offsetMs),
  });

const verify = (text: string, client = signedByWallet) =>
  verifySaveClaim({ client, pathWallet: WALLET, message: text, signature: "0x", now: NOW });

test("a claim dated by an agent with a wrong clock still counts", async () => {
  for (const minutes of [-120, -6, 2, 120]) assert.equal(isSkip(await verify(message(minutes * 60_000))), false);
});

test("a claim dated more than a day away is refused", async () => {
  for (const sign of [-1, 1]) {
    assert.equal(isSkip(await verify(message(sign * (SAVE_CLAIM_CLOCK_TOLERANCE_MS + 1)))), true);
  }
});

test("the wallet line counts in any letter case, and only with the wallet's signature", async () => {
  const retyped = message(0).replace(WALLET, WALLET.replace("E6E0", "e6E0"));
  assert.notEqual(retyped, message(0));
  assert.equal(isSkip(await verify(retyped)), false);
  const forged = { verifyMessage: async () => false } as unknown as BaseClient;
  assert.equal(isSkip(await verify(retyped, forged)), true);
});
