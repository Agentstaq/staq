import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DAY, WEEK, bucketize, change, cumulative, periodStats, rangeWindow, reserveTotals, sizeHistogram, topSavers, weekHourGrid, automaticStockBuys, unpricedText, productTotals, readSaves } from "./metrics.js";

const NOW = Date.UTC(2026, 11, 8, 12) / 1000;
const TODAY = Math.floor(NOW / DAY) * DAY;
const save = (owner, usd, daysAgo, hour = 10) => ({ owner, usd, ts: TODAY - daysAgo * DAY + hour * 3600, tx: `${owner}-${daysAgo}-${usd}` });

const SAVES = [save("a", 1, 40), save("a", 2, 5), save("b", 0.5, 5), save("b", 0.25, 0), save("c", 10, 0)];

describe("rangeWindow", () => {
  test("a 7-day window ends after today and has seven daily buckets, with an equal window before it", () => {
    const w = rangeWindow("7d", NOW);
    assert.equal(w.end, TODAY + DAY);
    assert.equal((w.end - w.start) / w.bucket, 7);
    assert.equal(w.start - w.previousStart, w.end - w.start);
  });

  test("all time starts at the first save and switches to weeks when it grows long", () => {
    assert.equal(rangeWindow("all", NOW, TODAY - 40 * DAY).bucket, DAY);
    const long = rangeWindow("all", NOW, TODAY - 400 * DAY);
    assert.equal(long.bucket, WEEK);
    assert.ok(long.start <= TODAY - 400 * DAY);
  });
});

describe("bucketize", () => {
  test("sums each day and tells new savers from returning ones", () => {
    const buckets = bucketize(SAVES, rangeWindow("7d", NOW));
    const today = buckets.at(-1);
    assert.deepEqual([today.usd, today.saves, today.savers, today.newSavers, today.returningSavers], [10.25, 2, 2, 1, 1]);
    const fiveDaysAgo = buckets.at(-6);
    assert.deepEqual([fiveDaysAgo.usd, fiveDaysAgo.newSavers, fiveDaysAgo.returningSavers], [2.5, 1, 1]);
  });

  test("cumulative carries everything saved before the window", () => {
    const points = cumulative(SAVES, rangeWindow("7d", NOW));
    assert.equal(points[0].usd, 1);
    assert.equal(points.at(-1).usd, 13.75);
  });
});

describe("periodStats", () => {
  test("compares the window with the one before it", () => {
    const { current, previous } = periodStats(SAVES, rangeWindow("7d", NOW));
    assert.deepEqual([current.usd, current.saves, current.savers, current.newSavers], [12.75, 4, 3, 2]);
    assert.equal(current.median, 1.25);
    assert.equal(previous.saves, 0);
    assert.equal(change(current.usd, previous.usd), null);
    assert.equal(change(15, 10), 0.5);
  });
});

test("save sizes fall into the right bins and every save is counted once", () => {
  const bins = sizeHistogram(SAVES);
  assert.deepEqual(bins.map((b) => b.saves), [0, 2, 2, 1, 0, 0]);
});

test("the week-hour grid puts a save on its weekday and hour", () => {
  const grid = weekHourGrid([save("a", 1, 0, 10)], rangeWindow("7d", NOW));
  assert.equal(grid[1][10], 1);
  assert.equal(grid.flat().reduce((s, n) => s + n, 0), 1);
});

test("top savers rank by dollars saved", () => {
  assert.deepEqual(topSavers(SAVES).map((s) => [s.owner, s.usd, s.saves]), [["c", 10, 1], ["a", 3, 2], ["b", 0.75, 2]]);
});

test("reserve totals count yield only where principal is known", () => {
  const totals = reserveTotals([
    { idle: 1, inVault: 10.5, principal: 10, hasPrincipal: true },
    { idle: 2, inVault: 3, principal: 0, hasPrincipal: false },
    { idle: 0, inVault: 0, principal: 0, hasPrincipal: true },
  ]);
  assert.deepEqual([totals.held, totals.earned, totals.funded, totals.count], [16.5, 0.5, 2, 3]);
});

describe("the whole product", () => {
  const TEAM = "0xee478415cc7a4576e6e03150223044127eb4d6b2";
  const USER = "0x" + "44".repeat(20);
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const log = (owner, amount, ts, coded = false) => ({ kind: "save", owner, token: USDC, amount: String(amount), ts, tx: `0x${ts}`, block: ts, coded });
  const now = 100 * 86400;

  test("setup dust is not a save", () => {
    const { saves, setups } = readSaves([log(USER, 1, 5), log(USER, 10000, 6), { kind: "reserve" }]);
    assert.equal(saves.length, 1);
    assert.equal(setups.length, 1);
  });

  test("team wallets are counted and also split out", () => {
    const { saves } = readSaves([log(TEAM, 2000000, now - 86400, true), log(USER, 500000, now - 20 * 86400)]);
    const totals = productTotals({ saves, created: [{ owner: TEAM }, { owner: USER }], now });
    assert.deepEqual([totals.reserves, totals.reservesOutside, totals.savers, totals.saversOutside], [2, 1, 2, 1]);
    assert.deepEqual([totals.usd, totals.usdOutside, totals.active7, totals.active30, totals.active30Outside], [2.5, 0.5, 1, 2, 1]);
    assert.deepEqual([totals.coded, totals.codeChecked], [1, 2]);
  });

  test("automatic stock buys are paused while any stock is unpriced", () => {
    const body = { index: "0x1", complete: false, stocks: [{ symbol: "NVDAc", valueUsdMicros: "1" }, { symbol: "MUc" }] };
    assert.deepEqual([automaticStockBuys({ ok: true, body }).state, automaticStockBuys({ ok: true, body }).unpriced], ["paused", ["MUc"]]);
    assert.equal(unpricedText(automaticStockBuys({ ok: true, body })), "No onchain price for MUc. ");
    assert.match(unpricedText({ unpriced: ["A", "B"], total: 2 }), /None of the 2/);
    assert.equal(automaticStockBuys({ ok: true, body: { index: null } }).state, "off");
    assert.equal(automaticStockBuys(null).state, "unknown");
  });
});
