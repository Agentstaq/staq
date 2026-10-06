import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { getAddress } from "viem";
import { isSaveTransfer, type SaveReceipt } from "./confirm.ts";

const raw = JSON.parse(readFileSync(new URL("./save-transfer.fixture.json", import.meta.url), "utf8"));
const real: SaveReceipt = {
  status: raw.status === "0x1" || raw.status === "success" ? "success" : "reverted",
  blockNumber: BigInt(raw.blockNumber),
  logs: raw.logs,
};

const WALLET = getAddress("0xee478415cc7a4576E6E03150223044127Eb4D6B2");
const RESERVE = getAddress("0xE03b26B45C42730D11a947784271085F351b6326");
const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const expected = { wallet: WALLET, reserve: RESERVE, token: USDC, amount: 500_000n, notBefore: 0n };

test("a real 0.5 USDC save into the reserve is recognised", () => {
  assert.equal(isSaveTransfer(real, expected), true);
});

test("the wrong amount, reserve, token or wallet is not that save", () => {
  assert.equal(isSaveTransfer(real, { ...expected, amount: 500_001n }), false);
  assert.equal(isSaveTransfer(real, { ...expected, reserve: getAddress("0x" + "1".repeat(40)) }), false);
  assert.equal(isSaveTransfer(real, { ...expected, token: getAddress("0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2") }), false);
  assert.equal(isSaveTransfer(real, { ...expected, wallet: getAddress("0x" + "2".repeat(40)) }), false);
});

test("a reverted transfer, or one mined before the trade, does not count", () => {
  assert.equal(isSaveTransfer({ ...real, status: "reverted" }, expected), false);
  assert.equal(isSaveTransfer(real, { ...expected, notBefore: real.blockNumber + 1n }), false);
});
