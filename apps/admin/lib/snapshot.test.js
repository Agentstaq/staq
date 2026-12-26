import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { AUTO_SAVE, BUILDER_SUFFIX, HUB, STOCK_INDEX, TENDERLY, USDC, completeLogs, createRpc, logSources, mergeHistory, scanLogs, unfinishedLogs } from "./chain.js";
import HISTORY from "./history.js";
import { readIndexView, readProducts, readTokenMarket } from "./products.js";
import { buildSnapshot, decide, keepStocks, shippedSnapshot, snapshotStore } from "./snapshot.js";

const ALLOCATED = "0xc075145fcd4a1c667c24972b4d380e0a8a0a202539e4b0e01f72aa25f670ad25";
const CREATED = "0x739adf8b125e1cb869504dd0b6ac871e3b32b9e67a21a214aac5f1e5f7c2528e";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const OWNER = "0x" + "11".repeat(20);
const RESERVE = "0x" + "22".repeat(20);
const STRANGER = "0x" + "33".repeat(20);
const pad = (value) => "0x" + String(value).replace(/^0x/, "").padStart(64, "0");
const hex = (n) => "0x" + n.toString(16);
const noPause = async () => {};
const empty = (next = 1000) => ({ hub: HUB, next, readTo: null, logs: [] });
const raw = (block, address, topics, data, index = 0) => ({ blockNumber: hex(block), logIndex: hex(index), transactionHash: pad(block), address, topics, data });
const saveAt = (block) => raw(block, HUB, [ALLOCATED, pad(OWNER), pad("aa")], pad((5000000).toString(16)));
const reserveAt = (block) => raw(block, HUB, [CREATED, pad(OWNER)], pad(RESERVE), 1);
const stockTo = (block, to) => raw(block, STOCK_INDEX, [TRANSFER, pad(STRANGER), pad(to)], pad((10n ** 18n).toString(16)));

function fakeChain(logs, { refuse = () => null } = {}) {
  const asked = [];
  const fetchImpl = async (url, init) => {
    const requests = JSON.parse(init.body);
    const answers = requests.map((request) => {
      const [{ fromBlock, toBlock, address }] = request.params;
      const from = parseInt(fromBlock, 16);
      const to = parseInt(toBlock, 16);
      const wanted = [address].flat().map((a) => a.toLowerCase());
      asked.push({ url, from, to, address });
      const error = refuse(url, from, to);
      return error ? { id: request.id, error: { message: error } } : { id: request.id, result: logs.filter((log) => wanted.includes(log.address.toLowerCase()) && parseInt(log.blockNumber, 16) >= from && parseInt(log.blockNumber, 16) <= to) };
    });
    return Response.json(answers);
  };
  return { fetchImpl, asked };
}

const A = { url: "https://a.test", span: 100, batch: 2 };
const B = { url: "https://b.test", span: 50, batch: 2 };

describe("scanning", () => {
  test("reads every block once and keeps saves, reserves and stock arrivals", async () => {
    const { fetchImpl, asked } = fakeChain([reserveAt(1005), saveAt(1010), stockTo(1300, RESERVE), stockTo(1301, STRANGER)]);
    const { chain } = await scanLogs(empty(), 1499, { sources: [A], fetchImpl, pause: noPause });
    assert.equal(chain.next, 1500);
    assert.deepEqual(chain.logs.map((log) => log.kind), ["reserve", "save", "stock"]);
    const staq = [...new Set(asked.filter((q) => q.address !== USDC).map((q) => `${q.from}-${q.to}`))];
    assert.deepEqual(staq, ["1000-1099", "1100-1199", "1200-1299", "1300-1399", "1400-1499"]);
    assert.deepEqual(asked[0].address, [HUB, AUTO_SAVE, STOCK_INDEX]);
  });

  test("USDC sent straight to a reserve is kept apart from saves, even in the range that created it", async () => {
    const usdcFrom = (block, from, amount, tx = pad(block)) => ({ ...raw(block, USDC, [TRANSFER, pad(from), pad(RESERVE)], pad(amount.toString(16)), 9), transactionHash: tx });
    const { fetchImpl } = fakeChain([reserveAt(1005), usdcFrom(1006, OWNER, 70), usdcFrom(1007, STRANGER, 80), saveAt(1010), usdcFrom(1010, OWNER, 5000000)]);
    const { chain } = await scanLogs(empty(), 1199, { sources: [A], fetchImpl, pause: noPause });
    assert.deepEqual(chain.logs.map((log) => [log.kind, log.amount]), [["reserve", undefined], ["direct", "70"], ["save", "5000000"]]);
  });

  test("a refused range is never skipped, and the next source carries on from it", async () => {
    const { fetchImpl } = fakeChain([saveAt(1150)], { refuse: (url, from) => (url === A.url && from >= 1100 ? "rate limited" : null) });
    const { chain, issues } = await scanLogs(empty(), 1299, { sources: [A, B], fetchImpl, pause: noPause });
    assert.equal(chain.next, 1300);
    assert.equal(chain.logs.length, 1);
    assert.match(issues[0], /a\.test: rate limited/);
  });

  test("when every source refuses, progress stops exactly at the last block read", async () => {
    const { fetchImpl } = fakeChain([], { refuse: (_url, from) => (from >= 1100 ? "no" : null) });
    const { chain } = await scanLogs(empty(), 1999, { sources: [A, B], fetchImpl, pause: noPause });
    assert.equal(chain.next, 1100);
  });

  test("the request budget ends a scan early and the next one resumes there", async () => {
    const { fetchImpl, asked } = fakeChain([]);
    const first = await scanLogs(empty(), 1999, { sources: [A], fetchImpl, maxRequests: 2 });
    assert.equal(first.chain.next, 1400);
    await scanLogs(first.chain, 1999, { sources: [A], fetchImpl });
    assert.equal(asked[4].from, 1400);
  });

  test("archive ranges stay inside what the archive source allows", () => {
    const archive = logSources().find((source) => source.url === TENDERLY);
    assert.equal(archive.span, 10000);
    assert.ok(archive.batch * 2 <= 5);
  });

  test("merging keeps every event once and the furthest block", () => {
    const save = { tx: "0x1", index: 0, block: 5, ts: 50, kind: "save", coded: true };
    const merged = mergeHistory({ hub: HUB, next: 10, readTo: { block: 9, ts: 90 }, logs: [save] }, { hub: HUB, next: 20, readTo: { block: 19, ts: 190 }, logs: [{ ...save, ts: 0, coded: undefined }] });
    assert.equal(merged.next, 20);
    assert.equal(merged.logs.length, 1);
    assert.equal(merged.logs[0].ts, 50);
    assert.equal(merged.logs[0].coded, true);
  });
});

describe("times and the builder code", () => {
  const chain = { hub: HUB, next: 20, readTo: null, logs: [{ tx: "0x1", index: 0, block: 5, ts: 0, kind: "save" }] };
  const reader = (input) => ({ batch: async (calls) => calls.map((call) => (call.method === "eth_getBlockByNumber" ? { result: { timestamp: hex(777) } } : { result: input === null ? null : { input } })) });

  test("the suffix is found even when a bundler puts bytes after it", async () => {
    const done = await completeLogs(reader("0x"), reader(`0xabcd${BUILDER_SUFFIX}0000`), chain);
    assert.equal(done.logs[0].coded, true);
    assert.equal(done.logs[0].ts, 777);
    assert.deepEqual(done.readTo, { block: 19, ts: 777 });
    assert.equal(unfinishedLogs(done), 0);
  });

  test("a transaction nobody returned stays unknown instead of counting as untagged", async () => {
    const done = await completeLogs(reader(null), reader(null), chain);
    assert.equal(done.logs[0].coded, undefined);
    assert.equal(unfinishedLogs(done), 1);
  });
});

describe("the shipped history", () => {
  test("covers launch onwards and every event is finished", () => {
    assert.equal(HISTORY.hub, HUB);
    assert.equal(HISTORY.readTo.block, HISTORY.next - 1);
    assert.equal(unfinishedLogs(HISTORY), 0);
    assert.equal(new Set(HISTORY.logs.map((log) => `${log.tx}:${log.index}`)).size, HISTORY.logs.length);
    assert.ok(HISTORY.logs.every((log, i) => i === 0 || log.block >= HISTORY.logs[i - 1].block));
    assert.ok(HISTORY.logs.filter((log) => log.kind === "reserve").length >= 9);
  });
});

describe("building a snapshot", () => {
  const history = { hub: HUB, next: 1000, readTo: { block: 999, ts: 900 }, logs: [] };
  const rpcAt = (head) => ({
    batch: async (calls) => calls.map(() => ({ result: { number: hex(head), timestamp: hex(5000) } })),
    host: () => "a.test",
    preferred: () => "a.test",
    issues: () => [],
  });
  const quiet = { status: async () => ({ ok: true }), products: async () => ({ token: { data: 1 } }), now: () => 6000 };

  test("is complete once it reaches the chain's settled blocks", async () => {
    const { fetchImpl } = fakeChain([]);
    const rpc = rpcAt(1500);
    const snapshot = await buildSnapshot({}, shippedSnapshot(history), { ...quiet, rpc, archive: rpc, sources: [A], scan: { fetchImpl } });
    assert.equal(snapshot.behind, 0);
    assert.equal(snapshot.complete, true);
    assert.equal(snapshot.chain.next, 1201);
  });

  test("says how far behind it is when the RPCs refuse, and keeps what it had", async () => {
    const { fetchImpl } = fakeChain([], { refuse: () => "no archive" });
    const rpc = rpcAt(1500);
    const previous = { ...shippedSnapshot(history), reserves: null };
    const snapshot = await buildSnapshot({}, previous, { ...quiet, rpc, archive: rpc, sources: [A], scan: { fetchImpl, pause: noPause } });
    assert.equal(snapshot.complete, false);
    assert.equal(snapshot.behind, 201);
    assert.match(snapshot.scanError, /no archive/);
    assert.equal(snapshot.chain.next, 1000);
  });

  test("a dead chain leaves the old reserves with their own time", async () => {
    const dead = { batch: async () => { throw new Error("down"); }, required: async () => { throw new Error("down"); }, values: async () => { throw new Error("down"); } };
    const created = { kind: "reserve", owner: OWNER, reserve: RESERVE, block: 1, index: 0, tx: "0x1", ts: 1 };
    const previous = { ...shippedSnapshot({ ...history, logs: [created] }), reserves: { rows: [1] }, reservesAt: 50 };
    const snapshot = await buildSnapshot({}, previous, { ...quiet, rpc: dead, archive: dead, sources: [A] });
    assert.equal(snapshot.complete, false);
    assert.deepEqual(snapshot.reserves, { rows: [1] });
    assert.equal(snapshot.reservesAt, 50);
    assert.match(snapshot.reservesError, /down/);
  });
});

describe("storing and serving", () => {
  function memoryCache() {
    const kept = new Map();
    return { match: async (key) => kept.get(key)?.clone(), put: async (key, response) => void kept.set(key, response) };
  }
  const history = { hub: HUB, next: 1000, readTo: { block: 999, ts: 900 }, logs: [{ tx: "0x1", index: 0, block: 5, ts: 5, kind: "save", coded: false }] };

  test("a slower refresh can't undo a faster one", async () => {
    const store = snapshotStore({}, memoryCache(), history);
    const base = shippedSnapshot(history);
    await store.write({ ...base, at: 10, chain: { ...history, next: 5000 } }, null);
    await store.write({ ...base, at: 11, chain: { ...history, next: 3000 } }, null);
    assert.equal((await store.read()).chain.next, 5000);
  });

  test("a stored snapshot older than the shipped history gains it", async () => {
    const cache = memoryCache();
    await snapshotStore({}, cache, { ...history, next: 1, logs: [] }).write({ ...shippedSnapshot({ ...history, next: 500, logs: [] }), at: 10 }, null);
    const read = await snapshotStore({}, cache, history).read();
    assert.equal(read.chain.next, 1000);
    assert.equal(read.chain.logs.length, 1);
  });

  test("KV is used when the local cache is empty", async () => {
    const kept = new Map();
    const env = { ADMIN_STORE: { get: async (key) => JSON.parse(kept.get(key) ?? "null"), put: async (key, body) => void kept.set(key, body) } };
    await snapshotStore(env, memoryCache(), history).write({ ...shippedSnapshot(history), at: 1000 }, null);
    assert.equal((await snapshotStore(env, memoryCache(), history).read()).at, 1000);
  });

  test("nothing ever waits: a page is served first and refreshed behind it", () => {
    const at = (age, complete = true) => ({ at: 1000 - age, complete, behind: complete ? 0 : 9 });
    assert.equal(decide(null, 1000, false), "ship-and-refresh");
    assert.equal(decide(at(5), 1000, false), "serve");
    assert.equal(decide(at(61), 1000, false), "serve-and-refresh");
    assert.equal(decide(at(5, false), 1000, false), "serve-and-refresh");
    assert.equal(decide(at(5), 1000, true), "serve");
    assert.equal(decide(at(11), 1000, true), "build");
  });
});

describe("outside sources", () => {
  test("one failing source keeps its last answer and leaves the others alone", async () => {
    const token = "0x64c68a01F873ddc08E2E3633a849edEaDE9f8bA3";
    const fetchImpl = async (url) => (url.includes("dexscreener") ? Response.json([{ baseToken: { address: token, symbol: "Staq" }, priceUsd: "2", liquidity: { usd: 5 }, volume: { h24: 7 } }]) : new Response("busy", { status: 429 }));
    const rpc = { required: async () => { throw new Error("rpc down"); } };
    const read = await readProducts(rpc, { index: { at: 40, data: { navUsd: 1 } } }, { fetchImpl, now: 100 });
    assert.equal(read.token.data.volume24hUsd, 7);
    assert.equal(read.token.at, 100);
    assert.deepEqual(read.index, { at: 40, data: { navUsd: 1 }, error: "Bankr answered HTTP 429" });
    assert.equal(read.indexMarket.data, null);
    assert.match(read.autoSave.error, /rpc down/);
  });

  test("an answer about another token is refused", () => {
    assert.throws(() => readTokenMarket([{ baseToken: { address: STRANGER } }]), /no pool/);
    assert.throws(() => readIndexView({ address: STRANGER, components: [] }), /another index/);
  });
});

describe("the API's index answer", () => {
  test("a missed answer keeps the last one, with its own time", () => {
    const known = keepStocks({ stocks: { ok: true, body: { complete: false } } }, null, 50);
    const missed = keepStocks({ stocks: { ok: false, error: "timed out" }, api: 1 }, known, 90);
    assert.deepEqual(missed, { api: 1, stocks: { ok: true, body: { complete: false }, readAt: 50, missed: "timed out" } });
    assert.equal(keepStocks({ stocks: { ok: false } }, null, 90).stocks.ok, false);
  });
});

describe("the RPC", () => {
  test("moves to the next provider and remembers why", async () => {
    const fetchImpl = async (url, init) => (url.includes("a.test") ? new Response("{}", { status: 403 }) : Response.json(JSON.parse(init.body).map(({ id }) => ({ id, result: "0x1" }))));
    const rpc = createRpc([A.url, B.url], fetchImpl, { pause: noPause });
    assert.deepEqual(await rpc.values([{ to: HUB, data: "0x" }]), ["0x1"]);
    assert.equal(rpc.host(), "b.test");
    assert.match(rpc.issues()[0], /a\.test: HTTP 403/);
  });

  test("a balance nobody answers is an error, never zero", async () => {
    const fetchImpl = async (_url, init) => Response.json(JSON.parse(init.body).map(({ id }) => ({ id, error: { message: "x" } })));
    await assert.rejects(createRpc([A.url], fetchImpl, { pause: noPause }).required([{ to: HUB, data: "0x" }]), /unanswered/);
  });
});
