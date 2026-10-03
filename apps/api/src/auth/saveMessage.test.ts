import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Hash } from "viem";
import { isSkip, type Skip } from "@staq/core";
import { formatSaveClaimMessage, parseSaveClaimMessage } from "./saveMessage.ts";
import { formatActionMessage, parseActionMessage } from "./actionMessage.ts";

const WALLET = getAddress("0x2222222222222222222222222222222222222222");
const SOURCE = `0x${"ab".repeat(32)}` as Hash;
const CLAIMANT = "c".repeat(32);

const message = formatSaveClaimMessage({
  wallet: WALLET,
  sourceTxHash: SOURCE,
  claimant: CLAIMANT,
  issuedAt: new Date("2026-10-03T10:00:00.000Z"),
});

test("a save claim round-trips", () => {
  const parsed = parseSaveClaimMessage(message);
  assert.equal(isSkip(parsed), false);
  if (isSkip(parsed)) return;
  assert.equal(parsed.wallet, WALLET);
  assert.equal(parsed.sourceTxHash, SOURCE);
  assert.equal(parsed.claimant, CLAIMANT);
});

test("a save claim is not a claim or yield authorisation, and the reverse", () => {
  // A signature collected for a routine save must never authorise moving money
  // out of the reserve, and a withdrawal signature must not stand in for a save.
  assert.equal(isSkip(parseActionMessage(message, "claim")), true);
  assert.equal(isSkip(parseActionMessage(message, "yield")), true);

  const claim = formatActionMessage({
    kind: "claim",
    wallet: WALLET,
    token: getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"),
    nonce: "b".repeat(64),
    issuedAt: new Date("2026-10-03T10:00:00.000Z"),
  });
  assert.match((parseSaveClaimMessage(claim) as Skip).detail ?? "", /not a save claim/);
});

test("a malformed claimant or source is refused", () => {
  assert.equal(isSkip(parseSaveClaimMessage(message.replace(CLAIMANT, "xyz"))), true);
  assert.equal(isSkip(parseSaveClaimMessage(message.replace(SOURCE, "0x1234"))), true);
});

test("a source hash in mixed case is normalised, so it names one transaction", () => {
  const upper = message.replace(SOURCE, `0x${"AB".repeat(32)}`);
  const parsed = parseSaveClaimMessage(upper);
  assert.equal(isSkip(parsed), false);
  if (isSkip(parsed)) return;
  assert.equal(parsed.sourceTxHash, SOURCE);
});
