import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isRefusal } from "./gate.ts";
import { checkRedeemInstruction, encodeIndexClaimCall, encodeIndexRedeemCall, type UntrustedInstruction } from "./redeemGate.ts";

const WALLET = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const ATTACKER = "0x00000000000000000000000000000000DeadBeef";
const MAG7 = "0x4A2F6e708868d503fd6401c24Dd13Bb44136591f";
const AAPLC = "0xb200000000000000000000000000000000000001";
const SHARES = 2_612_153_528_784_342_229n;

const VIEM_REDEEM_MAG7_SHARES_TO_WALLET = [
  "0x8f69a5f9",
  "00000000000000000000000000000000000000000000000024403bcb6df94cd5",
  "0000000000000000000000003c44cdddb6a900fa2b585dd299e03d12fa4293bc",
  "00000000000000000000000000000000000000000000000000000000000000a0",
  "00000000000000000000000000000000000000000000000000000000000000c0",
  "00000000000000000000000000000000000000000000000000000000000000e0",
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0000000000000000000000000000000000000000000000000000000000000000",
].join("");

function instruction(overrides: Partial<UntrustedInstruction> = {}): UntrustedInstruction {
  return { to: MAG7, data: VIEM_REDEEM_MAG7_SHARES_TO_WALLET, value: "0", ...overrides };
}

function reasonOf(result: unknown): string | undefined {
  return isRefusal(result) ? result.reason : undefined;
}

function check(overrides: Partial<UntrustedInstruction> = {}, shares = SHARES, staqIndex: string | null = MAG7) {
  return checkRedeemInstruction({ instruction: instruction(overrides), staqIndex: staqIndex ?? undefined, wallet: WALLET, shares });
}

test("the redeem the skill rebuilds is the call viem builds: eight words, every list empty", () => {
  assert.equal(encodeIndexRedeemCall(SHARES, WALLET), VIEM_REDEEM_MAG7_SHARES_TO_WALLET);
});

test("a redeem of the claimed shares into the wallet passes", () => {
  assert.equal(check(), undefined);
});

test("counterexample: a redeem paying the stocks to anyone but the wallet is refused", () => {
  const data = encodeIndexRedeemCall(SHARES, ATTACKER);
  assert.equal(reasonOf(check({ data })), "calldata_unexpected");
});

test("counterexample: a redeem that forfeits a stock's share is refused", () => {
  const forfeiting = [
    VIEM_REDEEM_MAG7_SHARES_TO_WALLET.slice(0, 10 + 7 * 64),
    "0000000000000000000000000000000000000000000000000000000000000001",
    AAPLC.slice(2).toLowerCase().padStart(64, "0"),
  ].join("");
  assert.equal(reasonOf(check({ data: forfeiting })), "calldata_unexpected");
});

test("a redeem of other shares than the ones claimed is refused", () => {
  assert.equal(reasonOf(check({ data: encodeIndexRedeemCall(SHARES + 1n, WALLET) })), "calldata_unexpected");
  assert.equal(reasonOf(check({}, 0n)), "amount_malformed");
});

test("a redeem addressed to anything but the checked STAQ index, or carrying value, is refused", () => {
  assert.equal(reasonOf(check({ to: ATTACKER })), "index_mismatch");
  assert.equal(reasonOf(check({ value: "1" })), "value_not_zero");
  assert.equal(reasonOf(check({}, SHARES, null)), "index_mismatch");
});

test("a deferred stock is collected with a claim the skill can rebuild", () => {
  assert.equal(
    encodeIndexClaimCall(AAPLC, WALLET),
    `0x21c0b342${AAPLC.slice(2).toLowerCase().padStart(64, "0")}${WALLET.slice(2).toLowerCase().padStart(64, "0")}`
  );
});
