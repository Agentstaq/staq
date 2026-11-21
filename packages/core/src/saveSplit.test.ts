import { strict as assert } from "node:assert";
import { test } from "node:test";
import { ALL_MORPHO } from "./rules.ts";
import { splitSave } from "./saveSplit.ts";

const HALF = { morphoBps: 5_000n, stocksBps: 5_000n };
const ELEVEN_STOCKS_AT_50_BPS = 2_760_078n;
const usd = (dollars: number) => BigInt(Math.round(dollars * 1_000_000));

test("a save too small to buy the index is saved in full, and its stocks share waits", () => {
  assert.deepEqual(
    splitSave({ save: usd(2), split: HALF, waitingForStocks: 0n, buyMinimum: ELEVEN_STOCKS_AT_50_BPS }),
    { buy: 0n, allocate: usd(2), stocksShare: usd(1), waitingAfter: usd(1) }
  );
});

test("small saves build up a waiting amount, and the first save big enough buys it with its own money", () => {
  let waiting = 0n;
  for (let i = 0; i < 3; i++) {
    const small = splitSave({ save: usd(2), split: HALF, waitingForStocks: waiting, buyMinimum: usd(3.01) });
    assert.equal(small.buy, 0n);
    waiting = small.waitingAfter;
  }
  assert.equal(waiting, usd(3));

  assert.deepEqual(splitSave({ save: usd(5), split: HALF, waitingForStocks: waiting, buyMinimum: usd(3.01) }), {
    buy: usd(5),
    allocate: 0n,
    stocksShare: usd(2.5),
    waitingAfter: usd(0.5),
  });
});

test("a large save with nothing waiting buys exactly its stocks share", () => {
  assert.deepEqual(
    splitSave({ save: usd(10), split: HALF, waitingForStocks: 0n, buyMinimum: ELEVEN_STOCKS_AT_50_BPS }),
    { buy: usd(5), allocate: usd(5), stocksShare: usd(5), waitingAfter: 0n }
  );
});

test("a large save catches up on what is waiting and saves the rest", () => {
  assert.deepEqual(
    splitSave({ save: usd(10), split: HALF, waitingForStocks: usd(3), buyMinimum: ELEVEN_STOCKS_AT_50_BPS }),
    { buy: usd(8), allocate: usd(2), stocksShare: usd(5), waitingAfter: 0n }
  );
});

test("a save never spends more than itself, however much is waiting", () => {
  const result = splitSave({ save: usd(4), split: HALF, waitingForStocks: usd(100), buyMinimum: ELEVEN_STOCKS_AT_50_BPS });
  assert.deepEqual(result, { buy: usd(4), allocate: 0n, stocksShare: usd(2), waitingAfter: usd(98) });
});

test("a save below the minimum never buys, however much is waiting", () => {
  const result = splitSave({ save: usd(2), split: HALF, waitingForStocks: usd(100), buyMinimum: ELEVEN_STOCKS_AT_50_BPS });
  assert.deepEqual(result, { buy: 0n, allocate: usd(2), stocksShare: usd(1), waitingAfter: usd(101) });
});

test("when no buy is possible the whole save goes to Morpho and the stocks share waits", () => {
  assert.deepEqual(splitSave({ save: usd(10), split: HALF, waitingForStocks: usd(3) }), {
    buy: 0n,
    allocate: usd(10),
    stocksShare: usd(5),
    waitingAfter: usd(8),
  });
});

test("an all-Morpho rule buys nothing and leaves an earlier waiting amount as it was", () => {
  assert.deepEqual(
    splitSave({ save: usd(10), split: ALL_MORPHO, waitingForStocks: usd(3), buyMinimum: ELEVEN_STOCKS_AT_50_BPS }),
    { buy: 0n, allocate: usd(10), stocksShare: 0n, waitingAfter: usd(3) }
  );
});

test("a remainder under a cent is spent on the buy rather than sent as a second transaction", () => {
  const result = splitSave({
    save: usd(10),
    split: HALF,
    waitingForStocks: usd(4.995),
    buyMinimum: ELEVEN_STOCKS_AT_50_BPS,
  });
  assert.deepEqual(result, { buy: usd(10), allocate: 0n, stocksShare: usd(5), waitingAfter: 0n });
});

test("an all-stocks rule buys the whole save once it reaches the minimum", () => {
  const allStocks = { morphoBps: 0n, stocksBps: 10_000n };
  assert.deepEqual(splitSave({ save: usd(3), split: allStocks, waitingForStocks: 0n, buyMinimum: ELEVEN_STOCKS_AT_50_BPS }), {
    buy: usd(3),
    allocate: 0n,
    stocksShare: usd(3),
    waitingAfter: 0n,
  });
});

test("every split adds up: nothing is lost, and nothing is bought below the minimum", () => {
  const minimum = ELEVEN_STOCKS_AT_50_BPS;
  for (const save of [0n, 1n, 9_999n, usd(1), usd(2.76), minimum, minimum + 1n, usd(5.53), usd(10), usd(1_000)]) {
    for (const waitingForStocks of [0n, 1n, usd(0.5), usd(2.76), usd(7), usd(5_000)]) {
      for (const stocksBps of [0n, 1n, 2_500n, 5_000n, 9_999n, 10_000n]) {
        const split = { morphoBps: 10_000n - stocksBps, stocksBps };
        const result = splitSave({ save, split, waitingForStocks, buyMinimum: minimum });
        const label = `save ${save}, waiting ${waitingForStocks}, stocks ${stocksBps}`;

        assert.equal(result.buy + result.allocate, save, label);
        assert.ok(result.buy === 0n || result.buy >= minimum, label);
        assert.ok(result.waitingAfter >= 0n, label);
        assert.ok(result.waitingAfter <= waitingForStocks + result.stocksShare, label);
        if (result.buy === 0n) assert.equal(result.waitingAfter, waitingForStocks + result.stocksShare, label);
      }
    }
  }
});

test("negative amounts are refused", () => {
  assert.throws(() => splitSave({ save: -1n, split: HALF, waitingForStocks: 0n }), RangeError);
  assert.throws(() => splitSave({ save: 1n, split: HALF, waitingForStocks: -1n }), RangeError);
});
