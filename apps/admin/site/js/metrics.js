import { isTeam } from "./team.js";

export const DAY = 86400;
export const WEEK = 7 * DAY;
export const SETUP_DUST_USD = 0.001;

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const NATIVE = "0x0000000000000000000000000000000000000000";

export function readSaves(logs) {
  const all = (logs || [])
    .filter((log) => log.kind === "save")
    .map((log) => {
      const token = log.token === USDC ? "usdc" : log.token === NATIVE ? "eth" : log.token;
      return {
        owner: String(log.owner).toLowerCase(),
        token,
        usd: token === "usdc" ? Number(BigInt(log.amount)) / 1e6 : 0,
        eth: token === "eth" ? Number(BigInt(log.amount)) / 1e18 : 0,
        ts: log.ts || 0,
        tx: log.tx,
        block: log.block,
        coded: log.coded,
      };
    });
  const isSetup = (save) => save.token === "usdc" && save.usd < SETUP_DUST_USD;
  return { saves: all.filter((save) => !isSetup(save)), setups: all.filter(isSetup) };
}

export function productTotals({ saves, created, now }) {
  const savers = new Set(saves.map((save) => save.owner));
  const outside = (wallets) => [...wallets].filter((wallet) => !isTeam(wallet)).length;
  const outsideSaves = saves.filter((save) => !isTeam(save.owner));
  const sum = (list) => list.reduce((total, save) => total + save.usd, 0);
  const within = (days) => new Set(saves.filter((save) => save.ts > now - days * DAY && save.ts <= now).map((save) => save.owner));
  const checked = saves.filter((save) => typeof save.coded === "boolean");
  return {
    reserves: created.length,
    reservesOutside: outside(new Set(created.map((log) => log.owner))),
    savers: savers.size,
    saversOutside: outside(savers),
    saves: saves.length,
    savesOutside: outsideSaves.length,
    usd: sum(saves),
    usdOutside: sum(outsideSaves),
    eth: saves.reduce((total, save) => total + save.eth, 0),
    active7: within(7).size,
    active30: within(30).size,
    active30Outside: outside(within(30)),
    last: saves.reduce((latest, save) => Math.max(latest, save.ts), 0),
    coded: checked.filter((save) => save.coded).length,
    codeChecked: checked.length,
  };
}

export function directTotals(logs) {
  const usd = (list) => list.reduce((total, log) => total + Number(BigInt(log.amount)) / 1e6, 0);
  const outside = logs.filter((log) => !isTeam(log.owner));
  return { count: logs.length, usd: usd(logs), usdOutside: usd(outside), last: logs.reduce((latest, log) => Math.max(latest, log.ts), 0) };
}

export function reservesPerBucket(created, window) {
  const n = Math.round((window.end - window.start) / window.bucket);
  const buckets = Array.from({ length: n }, (_, i) => ({ start: window.start + i * window.bucket, team: 0, outside: 0 }));
  for (const log of created) {
    if (!log.ts || log.ts < window.start || log.ts >= window.end) continue;
    buckets[Math.floor((log.ts - window.start) / window.bucket)][isTeam(log.owner) ? "team" : "outside"] += 1;
  }
  return buckets;
}

export function stockSaves({ rows, arrivals, navPerShare }) {
  const holding = (rows || []).filter((row) => row.stocks > 0);
  const shares = holding.reduce((total, row) => total + row.stocks, 0);
  const received = arrivals.reduce((total, log) => total + Number(BigInt(log.amount)) / 1e18, 0);
  return { reserves: holding.length, shares, usd: navPerShare == null ? null : shares * navPerShare, buys: arrivals.length, received };
}

export function unpricedText({ unpriced, total }) {
  if (!unpriced.length) return "";
  if (unpriced.length === total) return `None of the ${total} stocks has a price right now. `;
  return `No onchain price for ${new Intl.ListFormat("en-GB").format(unpriced)}. `;
}

export function automaticStockBuys(stocks) {
  if (!stocks) return { state: "unknown", unpriced: [], reason: "Not read yet." };
  if (!stocks.ok) return { state: "unknown", unpriced: [], reason: "The STAQ API didn't answer about its index." };
  if (!stocks.body?.index) return { state: "off", unpriced: [], reason: "The API has no index set, so every save stays in USDC." };
  const total = (stocks.body.stocks || []).length;
  const unpriced = (stocks.body.stocks || []).filter((stock) => stock.valueUsdMicros === undefined).map((stock) => stock.symbol || stock.token);
  if (!stocks.body.complete) return { state: "paused", unpriced, total, reason: "The API only buys when every stock has an onchain price, so the stocks share of a save goes into the reserve as USDC instead." };
  return { state: "on", unpriced, total, reason: "Every stock is priced, so a save big enough to meet the minimum can buy $DOZEN into the reserve." };
}

export const RANGES = [
  { key: "7d", label: "7 days", days: 7 },
  { key: "30d", label: "30 days", days: 30 },
  { key: "90d", label: "90 days", days: 90 },
  { key: "all", label: "All time", days: null },
];

export const SIZE_BINS = [
  { label: "< $0.10", max: 0.1 },
  { label: "$0.10–1", max: 1 },
  { label: "$1–10", max: 10 },
  { label: "$10–100", max: 100 },
  { label: "$100–1K", max: 1000 },
  { label: "$1K+", max: Infinity },
];

const startOfDay = (ts) => Math.floor(ts / DAY) * DAY;

export function rangeWindow(key, now, firstTs) {
  const range = RANGES.find((r) => r.key === key) || RANGES[1];
  const end = startOfDay(now) + DAY;
  const earliest = firstTs ? startOfDay(firstTs) : end - 30 * DAY;
  const days = range.days ?? Math.max(7, Math.round((end - earliest) / DAY));
  const bucket = days > 120 ? WEEK : DAY;
  const start = end - Math.ceil((days * DAY) / bucket) * bucket;
  return { key: range.key, label: range.label, start, end, bucket, previousStart: start - (end - start) };
}

export function firstSaves(saves) {
  const first = new Map();
  for (const save of saves) {
    if (!save.ts) continue;
    const known = first.get(save.owner);
    if (known === undefined || save.ts < known) first.set(save.owner, save.ts);
  }
  return first;
}

export function bucketize(saves, window) {
  const first = firstSaves(saves);
  const n = Math.round((window.end - window.start) / window.bucket);
  const buckets = Array.from({ length: n }, (_, i) => ({ start: window.start + i * window.bucket, usd: 0, saves: 0, savers: new Set(), newSavers: 0, returningSavers: 0 }));
  for (const save of saves) {
    if (!save.ts || save.ts < window.start || save.ts >= window.end) continue;
    const bucket = buckets[Math.floor((save.ts - window.start) / window.bucket)];
    bucket.usd += save.usd;
    bucket.saves += 1;
    bucket.savers.add(save.owner);
  }
  for (const bucket of buckets) {
    for (const owner of bucket.savers) {
      const firstTs = first.get(owner);
      if (firstTs >= bucket.start && firstTs < bucket.start + window.bucket) bucket.newSavers += 1;
      else bucket.returningSavers += 1;
    }
  }
  return buckets.map((bucket) => ({ ...bucket, savers: bucket.savers.size }));
}

export function cumulative(saves, window) {
  const before = saves.filter((save) => save.ts && save.ts < window.start).reduce((sum, save) => sum + save.usd, 0);
  let running = before;
  return bucketize(saves, window).map((bucket) => {
    running += bucket.usd;
    return { start: bucket.start, end: bucket.start + window.bucket, usd: running };
  });
}

function stats(saves, from, to, first) {
  const inside = saves.filter((save) => save.ts && save.ts >= from && save.ts < to);
  const savers = new Set(inside.map((save) => save.owner));
  const newSavers = [...savers].filter((owner) => first.get(owner) >= from).length;
  const usd = inside.reduce((sum, save) => sum + save.usd, 0);
  const amounts = inside.map((save) => save.usd).sort((a, b) => a - b);
  const median = amounts.length ? (amounts.length % 2 ? amounts[(amounts.length - 1) / 2] : (amounts[amounts.length / 2 - 1] + amounts[amounts.length / 2]) / 2) : 0;
  return { usd, saves: inside.length, savers: savers.size, newSavers, average: inside.length ? usd / inside.length : 0, median };
}

export function periodStats(saves, window) {
  const first = firstSaves(saves);
  return {
    current: stats(saves, window.start, window.end, first),
    previous: stats(saves, window.previousStart, window.start, first),
  };
}

export function change(current, previous) {
  if (!previous) return current ? null : 0;
  return (current - previous) / previous;
}

export function sizeHistogram(saves) {
  const bins = SIZE_BINS.map((bin) => ({ ...bin, saves: 0, usd: 0 }));
  for (const save of saves) {
    if (!(save.usd > 0)) continue;
    const bin = bins.find((b) => save.usd < b.max);
    bin.saves += 1;
    bin.usd += save.usd;
  }
  return bins;
}

export function weekHourGrid(saves, window, offsetMinutes = 0) {
  const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
  for (const save of saves) {
    if (!save.ts || save.ts < window.start || save.ts >= window.end) continue;
    const local = new Date((save.ts - offsetMinutes * 60) * 1000);
    grid[(local.getUTCDay() + 6) % 7][local.getUTCHours()] += 1;
  }
  return grid;
}

export function topSavers(saves, limit = 10) {
  const byOwner = new Map();
  for (const save of saves) {
    const entry = byOwner.get(save.owner) || { owner: save.owner, usd: 0, saves: 0, last: 0 };
    entry.usd += save.usd;
    entry.saves += 1;
    entry.last = Math.max(entry.last, save.ts || 0);
    byOwner.set(save.owner, entry);
  }
  return [...byOwner.values()].sort((a, b) => b.usd - a.usd || b.saves - a.saves).slice(0, limit);
}

export function activeSavers(saves, now, days) {
  return new Set(saves.filter((save) => save.ts && save.ts > now - days * DAY && save.ts <= now).map((save) => save.owner)).size;
}

export function reserveTotals(rows) {
  const idle = rows.reduce((sum, row) => sum + row.idle, 0);
  const inVault = rows.reduce((sum, row) => sum + row.inVault, 0);
  const principal = rows.reduce((sum, row) => sum + row.principal, 0);
  const earned = rows.filter((row) => row.hasPrincipal && row.inVault > 0).reduce((sum, row) => sum + Math.max(0, row.inVault - row.principal), 0);
  return { idle, inVault, principal, earned, held: idle + inVault, funded: rows.filter((row) => row.idle + row.inVault >= SETUP_DUST_USD || row.stocks > 0).length, count: rows.length };
}
