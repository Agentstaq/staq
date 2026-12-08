import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DAY, WEEK, bucketize, change, cumulative, periodStats, rangeWindow, reserveTotals, sizeHistogram, topSavers, weekHourGrid } from "./metrics.js";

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
