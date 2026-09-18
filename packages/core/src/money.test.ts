import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  applyBasisPoints,
  isDust,
  isWithinPegBand,
  stableToUsdMicros,
  tokenToUsdMicros,
  usdMicrosToStable,
  usdMicrosToToken,
} from "./money.ts";

test("applyBasisPoints multiplies before dividing and rounds down", () => {
  // 10% of $15.55
  assert.equal(applyBasisPoints(15_550_000n, 1_000n), 1_555_000n);
  // 0.01% of $1.00 is $0.0001, which survives as micros rather than vanishing
  assert.equal(applyBasisPoints(1_000_000n, 1n), 100n);
  // rounding is down, never up: 1% of 999 micros is 9.99 -> 9
  assert.equal(applyBasisPoints(999n, 100n), 9n);
});

test("applyBasisPoints rejects negative inputs", () => {
  assert.throws(() => applyBasisPoints(-1n, 1_000n), RangeError);
  assert.throws(() => applyBasisPoints(1n, -1_000n), RangeError);
});

test("isDust draws the line at exactly one cent", () => {
  assert.equal(isDust(9_999n), true);
  assert.equal(isDust(10_000n), false);
});

test("usdMicrosToToken converts $20 at $3000/ETH into wei, rounded down", () => {
  const wei = usdMicrosToToken(20_000_000n, 3_000_00000000n, 8, 18);
  assert.equal(wei, 6_666_666_666_666_666n);
});

test("usdMicrosToToken and tokenToUsdMicros round-trip without inflating", () => {
  const price = 3_142_12345678n; // $3142.12345678
  const usd = 137_420_000n; // $137.42

  const wei = usdMicrosToToken(usd, price, 8, 18);
  const back = tokenToUsdMicros(wei, price, 8, 18);

  // Rounding is toward the user: the round-trip never produces more than we started with.
  assert.ok(back <= usd, `${back} should not exceed ${usd}`);
  assert.ok(usd - back <= 1n, `round-trip drifted by ${usd - back} micros`);
});

test("usdMicrosToToken handles a 6-decimal token without precision loss", () => {
  // USDC at exactly $1.00 from an 8-decimal feed
  assert.equal(usdMicrosToToken(20_000_000n, 100_000_000n, 8, 6), 20_000_000n);
});

test("token conversions reject a zero or negative price", () => {
  assert.throws(() => usdMicrosToToken(1n, 0n, 8, 18), RangeError);
  assert.throws(() => tokenToUsdMicros(1n, -1n, 8, 18), RangeError);
});

test("peg band accepts a dollar and rejects a depeg", () => {
  assert.equal(isWithinPegBand(100_000_000n, 8), true);
  assert.equal(isWithinPegBand(100_990_000n, 8), true); // +0.99%
  assert.equal(isWithinPegBand(99_010_000n, 8), true); // -0.99%
  assert.equal(isWithinPegBand(101_000_001n, 8), false); // just past +1%
  assert.equal(isWithinPegBand(95_000_000n, 8), false); // a real depeg
});

test("stable conversions are exact in both directions", () => {
  // USDC: 6 decimals, same scale as USD micros
  assert.equal(stableToUsdMicros(20_000_000n, 6), 20_000_000n);
  assert.equal(usdMicrosToStable(20_000_000n, 6), 20_000_000n);
  // A hypothetical 18-decimal stable
  assert.equal(stableToUsdMicros(20_000_000_000_000_000_000n, 18), 20_000_000n);
  assert.equal(usdMicrosToStable(20_000_000n, 18), 20_000_000_000_000_000_000n);
});
