import { strict as assert } from "node:assert";
import { test } from "node:test";
import { amountText } from "./words.ts";

test("amounts are rounded down for reading, and never to nothing", () => {
  assert.equal(amountText("USDC", 10_000_000n), "$10.00 of USDC");
  assert.equal(amountText("ETH", 59_012_345_678_901_234n), "0.0590123 ETH");
  assert.equal(amountText("cbBTC", 1n), "0.00000001 cbBTC");
  assert.equal(amountText("BNKR", 1_234_567_890_000_000_000_000_000n), "1234567 BNKR");
  assert.equal(amountText("AERO", 12_345_678_000_000_000_000n), "12.3456 AERO");
  assert.equal(amountText("ETH", 2_000_000_000_000_000_000n), "2 ETH");
});
