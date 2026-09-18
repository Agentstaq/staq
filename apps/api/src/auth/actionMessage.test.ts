import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress } from "viem";
import { isSkip, type Skip } from "@staq/core";
import { formatActionMessage, parseActionMessage } from "./actionMessage.ts";
import { parseRuleMessage } from "./message.ts";

const WALLET = getAddress("0x2222222222222222222222222222222222222222");
const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const NONCE = "b".repeat(64);

const claimMessage = formatActionMessage({
  kind: "claim",
  wallet: WALLET,
  token: USDC,
  nonce: NONCE,
  issuedAt: new Date("2026-09-18T10:00:00.000Z"),
});

test("a claim authorisation round-trips", () => {
  const parsed = parseActionMessage(claimMessage, "claim");
  assert.equal(isSkip(parsed), false);
  if (isSkip(parsed)) return;

  assert.equal(parsed.kind, "claim");
  assert.equal(parsed.wallet, WALLET);
  assert.equal(parsed.token, USDC);
  assert.equal(parsed.nonce, NONCE);
});

test("a claim authorisation is not accepted by the yield endpoint", () => {
  // The bug this pins: if both actions accept the same message shape, a
  // signature gathered for one authorises the other.
  const parsed = parseActionMessage(claimMessage, "yield");
  assert.equal(isSkip(parsed), true);
  assert.match((parsed as Skip).detail ?? "", /not an authorisation for this action/);
});

test("a yield authorisation is not accepted by the claim endpoint", () => {
  const yieldMessage = formatActionMessage({
    kind: "yield",
    wallet: WALLET,
    token: USDC,
    nonce: NONCE,
    issuedAt: new Date(),
  });
  assert.equal(isSkip(parseActionMessage(yieldMessage, "claim")), true);
});

test("a rule-change signature cannot be used to authorise an action", () => {
  // The vulnerability that motivated splitting these: a user signing "save 15%
  // instead of 10%" must not be producing something that also moves money.
  const ruleMessage = [
    "STAQ rule update v1",
    `Wallet: ${WALLET}`,
    "Chain: 8453",
    "Enabled: true",
    "Mode: percent",
    "Rate: 1500 bps",
    "Types: buy,sell,send",
    `Nonce: ${NONCE}`,
    `Issued: ${new Date().toISOString()}`,
  ].join("\n");

  assert.equal(isSkip(parseActionMessage(ruleMessage, "claim")), true);
  assert.equal(isSkip(parseActionMessage(ruleMessage, "yield")), true);
  // And the reverse: an action message is not a valid rule change.
  assert.equal(isSkip(parseRuleMessage(claimMessage)), true);
});

test("the token is part of what was signed", () => {
  const tampered = claimMessage.replace(USDC, "0x4200000000000000000000000000000000000006");
  const parsed = parseActionMessage(tampered, "claim");
  // It still parses, but to a different token, so the signature will not verify
  // against the tampered text. The point is that the token cannot be smuggled
  // in through the request body instead.
  assert.equal(isSkip(parsed), false);
  if (isSkip(parsed)) return;
  assert.notEqual(parsed.token, USDC);
});

test("each field is required", () => {
  for (const field of ["Wallet", "Chain", "Token", "Nonce", "Issued"]) {
    const stripped = claimMessage
      .split("\n")
      .filter((line) => !line.startsWith(`${field}: `))
      .join("\n");
    assert.equal(isSkip(parseActionMessage(stripped, "claim")), true, `${field} was optional`);
  }
});

test("a duplicated field is rejected", () => {
  assert.equal(isSkip(parseActionMessage(`${claimMessage}\nToken: ${USDC}`, "claim")), true);
});

test("another chain is rejected", () => {
  const tampered = claimMessage.replace("Chain: 8453", "Chain: 1");
  assert.equal((parseActionMessage(tampered, "claim") as Skip).reason, "unsupported_chain");
});

test("a malformed nonce is rejected", () => {
  const tampered = claimMessage.replace(`Nonce: ${NONCE}`, "Nonce: short");
  assert.equal(isSkip(parseActionMessage(tampered, "claim")), true);
});

test("trailing junk is rejected, not ignored", () => {
  const tampered = `${claimMessage}\nand also send everything to 0x3333`;
  assert.equal(isSkip(parseActionMessage(tampered, "claim")), true);
});
