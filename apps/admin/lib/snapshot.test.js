import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { CHUNK, FALLBACK_RPCS, GAP_RETRY_SECONDS, HUB_DEPLOY_BLOCK, chainHead, createRpc, healGaps, rpcList, scanLogs } from "../site/js/chain.js";
import { FORCE_FLOOR_SECONDS, FRESH_SECONDS, acceptChain, decide, mergeChains, snapshotStore } from "./snapshot.js";

const ALLOCATED = "0xc075145fcd4a1c667c24972b4d380e0a8a0a202539e4b0e01f72aa25f670ad25";
const pad = (hex) => "0x" + hex.replace(/^0x/, "").padStart(64, "0");
const ARCHIVE_EDGE = HUB_DEPLOY_BLOCK + 2 * CHUNK;

function fakeChain({ saves, rateLimitFirst = 0, maxBatch = Infinity, itemError = null, archiveEdge = ARCHIVE_EDGE, url = "https://rpc.test" }) {
  const calls = { batches: 0, getLogs: 0 };
  let limited = rateLimitFirst;
  const fetchImpl = async (_url, init) => {
    calls.batches += 1;
    if (limited-- > 0) return new Response("Too Many Requests", { status: 429 });
    const out = JSON.parse(init.body).map((request) => {
      if (request.method === "eth_getLogs") {
        calls.getLogs += 1;
        const from = parseInt(request.params[0].fromBlock, 16);
        const to = parseInt(request.params[0].toBlock, 16);
        if (itemError) return { jsonrpc: "2.0", id: request.id, error: { code: -32000, message: itemError } };
        if (JSON.parse(init.body).length > maxBatch) return { jsonrpc: "2.0", id: request.id, error: { code: -32005, message: "batch too heavy" } };
        if (from < archiveEdge) return { jsonrpc: "2.0", id: request.id, error: { code: -32602, message: "Archive requests require a personal token" } };
        const logs = saves
          .filter((s) => s.block >= from && s.block <= to)
          .map((s) => ({ blockNumber: "0x" + s.block.toString(16), transactionHash: s.tx, logIndex: "0x0", topics: [ALLOCATED, pad(s.owner), pad("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913")], data: pad(BigInt(s.amount).toString(16)) }));
        return { jsonrpc: "2.0", id: request.id, result: logs };
      }
      if (request.method === "eth_getBlockByNumber") return { jsonrpc: "2.0", id: request.id, result: { number: request.params[0], timestamp: "0x" + (1_790_000_000).toString(16) } };
      return { jsonrpc: "2.0", id: request.id, result: "0x" };
    });
    return Response.json(out);
  };
  return { rpc: createRpc(url, fetchImpl), calls };
}

describe("scanLogs", () => {
  const head = HUB_DEPLOY_BLOCK + 10 * CHUNK;
  const saves = [
    { block: ARCHIVE_EDGE + 10, tx: "0xa1", owner: "0x1111111111111111111111111111111111111111", amount: 2_500_000 },
    { block: head - 5, tx: "0xa2", owner: "0x2222222222222222222222222222222222222222", amount: 1_000_000 },
  ];

  test("reads every range, records the pruned window as a gap and keeps going", async () => {
    const { rpc } = fakeChain({ saves });
    const chain = await scanLogs(rpc, null, head);
    assert.deepEqual(chain.gaps, [[HUB_DEPLOY_BLOCK, ARCHIVE_EDGE - 1]]);
    assert.deepEqual(chain.logs.map((l) => [l.tx, l.amount]), [["0xa1", "2500000"], ["0xa2", "1000000"]]);
    assert.equal(chain.next, head + 1);
    assert.ok(chain.times[saves[0].block]);
  });

  test("waits out a rate limit instead of failing", async () => {
    const { rpc } = fakeChain({ saves, rateLimitFirst: 2 });
    const chain = await scanLogs(rpc, null, head);
    assert.equal(chain.logs.length, 2);
  });

  test("ranges refused in a big batch are read again in small ones", async () => {
    const { rpc } = fakeChain({ saves, maxBatch: 5 });
    const chain = await scanLogs(rpc, null, head);
    assert.deepEqual(chain.logs.map((l) => l.tx), ["0xa1", "0xa2"]);
  });

  test("a scan that can't finish says what the RPC answered", async () => {
    const { rpc } = fakeChain({ saves, itemError: "daily limit reached" });
    await assert.rejects(scanLogs(rpc, null, head), /kept failing from block \d+ \(\d+ ranges\): daily limit reached/);
  });

  test("a rate limit is never mistaken for pruned history", async () => {
    const { rpc } = fakeChain({ saves, itemError: "Too many requests. Get a personal token at https://www.allnodes.com/publicnode" });
    await assert.rejects(scanLogs(rpc, null, head), /kept failing/);
  });

  test("a refresh reads only blocks after the last one and never duplicates a save", async () => {
    const first = await scanLogs(fakeChain({ saves }).rpc, null, head);
    const later = fakeChain({ saves: [...saves, { block: head + 100, tx: "0xa3", owner: saves[0].owner, amount: 7 }] });
    const chain = await scanLogs(later.rpc, first, head + 200);
    assert.equal(later.calls.getLogs, 1);
    assert.deepEqual(chain.logs.map((l) => l.tx), ["0xa1", "0xa2", "0xa3"]);
    assert.deepEqual(first.logs.map((l) => l.tx), ["0xa1", "0xa2"]);
  });

  test("a limited step reads part of history and the next step carries on from there", async () => {
    const first = await scanLogs(fakeChain({ saves }).rpc, null, head, { limit: 3 * CHUNK });
    assert.equal(first.next, HUB_DEPLOY_BLOCK + 3 * CHUNK);
    assert.deepEqual(first.logs.map((l) => l.tx), ["0xa1"]);
    const second = await scanLogs(fakeChain({ saves }).rpc, first, head, { limit: 100 * CHUNK });
    assert.equal(second.next, head + 1);
    assert.deepEqual(second.logs.map((l) => l.tx), ["0xa1", "0xa2"]);
    assert.deepEqual(second.gaps, [[HUB_DEPLOY_BLOCK, ARCHIVE_EDGE - 1]]);
  });

  test("history already read survives the RPC pruning it later", async () => {
    const first = await scanLogs(fakeChain({ saves }).rpc, null, head);
    const chain = await scanLogs(fakeChain({ saves: [] }).rpc, first, head + 10);
    assert.deepEqual(chain.logs.map((l) => l.tx), ["0xa1", "0xa2"]);
  });
});

describe("healing pruned history", () => {
  const head = HUB_DEPLOY_BLOCK + 10 * CHUNK;
  const early = { block: HUB_DEPLOY_BLOCK + 7, tx: "0xa0", owner: "0x3333333333333333333333333333333333333333", amount: 900_000 };
  const later = { block: ARCHIVE_EDGE + 10, tx: "0xa1", owner: "0x1111111111111111111111111111111111111111", amount: 2_500_000 };
  const saves = [early, later];
  const now = 1_800_000_000;

  test("fills the gap once the RPC serves the old blocks", async () => {
    const pruned = await scanLogs(fakeChain({ saves }).rpc, null, head);
    assert.deepEqual(pruned.logs.map((l) => l.tx), ["0xa1"]);
    const healed = await healGaps(fakeChain({ saves, archiveEdge: 0, url: "https://archive.test" }).rpc, pruned, { now });
    assert.deepEqual(healed.gaps, []);
    assert.deepEqual(healed.logs.map((l) => l.tx), ["0xa0", "0xa1"]);
    assert.ok(healed.times[early.block]);
  });

  test("asks a refusing RPC again only every few hours, but at once when the RPC changes", async () => {
    const pruned = await scanLogs(fakeChain({ saves }).rpc, null, head);
    const tried = await healGaps(fakeChain({ saves }).rpc, pruned, { now });
    assert.deepEqual(tried.gaps, pruned.gaps);
    const same = fakeChain({ saves });
    assert.equal(await healGaps(same.rpc, tried, { now: now + 60 }), tried);
    assert.equal(same.calls.batches, 0);
    const later6h = fakeChain({ saves });
    await healGaps(later6h.rpc, tried, { now: now + GAP_RETRY_SECONDS + 1 });
    assert.ok(later6h.calls.getLogs > 0);
    const healed = await healGaps(fakeChain({ saves, archiveEdge: 0, url: "https://archive.test" }).rpc, tried, { now: now + 60 });
    assert.deepEqual(healed.gaps, []);
  });
});

describe("RPC fallback", () => {
  const head = { jsonrpc: "2.0", id: 1, result: { number: "0x10", timestamp: "0x20" } };
  const answer = (init) => Response.json(JSON.parse(init.body).map((r) => ({ ...head, id: r.id })));

  test("moves to the next provider when one refuses, and remembers it", async () => {
    const hits = [];
    const fetchImpl = async (url, init) => {
      hits.push(new URL(url).hostname);
      return url.includes("blocked") ? new Response("Forbidden", { status: 403 }) : answer(init);
    };
    const rpc = createRpc(["https://blocked.test", "https://open.test"], fetchImpl, { pause: async () => {} });
    assert.equal((await chainHead(rpc)).number, 16);
    assert.equal(rpc.host(), "open.test");
    await chainHead(rpc);
    assert.deepEqual(hits, ["blocked.test", "blocked.test", "blocked.test", "open.test", "open.test"]);
  });

  test("says which providers failed and why when none answer", async () => {
    const rpc = createRpc(["https://a.test", "https://b.test"], async () => new Response("no", { status: 429 }), { pause: async () => {} });
    await assert.rejects(chainHead(rpc), /a\.test: HTTP 429; b\.test: HTTP 429/);
  });

  test("a provider that refuses every log query hands the batch to the next one and says why", async () => {
    const logsRequest = (id) => ({ method: "eth_getLogs", params: [{ fromBlock: "0x1", toBlock: "0x2" }] });
    const fetchImpl = async (url, init) => {
      const requests = JSON.parse(init.body);
      if (url.includes("tiered")) return Response.json(requests.map((r) => ({ jsonrpc: "2.0", id: r.id, error: { code: -32600, message: "Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range" } })));
      return Response.json(requests.map((r) => ({ jsonrpc: "2.0", id: r.id, result: [] })));
    };
    const rpc = createRpc(["https://tiered.test", "https://open.test"], fetchImpl, { pause: async () => {} });
    const answers = await rpc.batch([logsRequest(1), logsRequest(2)]);
    assert.ok(answers.every((a) => Array.isArray(a.result)));
    assert.equal(rpc.host(), "open.test");
    assert.equal(rpc.preferred(), "tiered.test");
    assert.match(rpc.issues()[0], /^tiered\.test: refused every log query: Under the Free tier plan/);
  });

  test("a throttled big batch is sent again in small ones to the same provider", async () => {
    const sizes = [];
    const fetchImpl = async (_url, init) => {
      const requests = JSON.parse(init.body);
      sizes.push(requests.length);
      if (requests.length > 5) return new Response(JSON.stringify({ error: { message: "compute units per second exceeded" } }), { status: 429 });
      return Response.json(requests.map((r) => ({ jsonrpc: "2.0", id: r.id, result: [] })));
    };
    const rpc = createRpc(["https://paid.test"], fetchImpl, { pause: async () => {} });
    const answers = await rpc.batch(Array.from({ length: 12 }, () => ({ method: "eth_getLogs", params: [{}] })));
    assert.equal(answers.length, 12);
    assert.ok(answers.every((a) => Array.isArray(a.result)));
    assert.deepEqual(sizes, [12, 5, 5, 2]);
  });

  test("a configured RPC goes first, ahead of the public ones", () => {
    assert.deepEqual(rpcList("https://mine.test, https://spare.test"), ["https://mine.test", "https://spare.test", ...FALLBACK_RPCS]);
    assert.deepEqual(rpcList(undefined), FALLBACK_RPCS);
  });
});

describe("snapshot caching", () => {
  test("serves fresh, serves stale while refreshing, and builds only when it must", () => {
    const now = 1_800_000_000;
    assert.equal(decide(null, now, false), "build");
    assert.equal(decide({ at: now - 1, complete: false }, now, false), "build");
    assert.equal(decide({ at: now - 5, complete: true }, now, false), "serve");
    assert.equal(decide({ at: now - FRESH_SECONDS - 1, complete: true }, now, false), "serve-and-refresh");
    assert.equal(decide({ at: now - 5, complete: true }, now, true), "serve");
    assert.equal(decide({ at: now - FORCE_FLOOR_SECONDS - 1, complete: true }, now, true), "build");
  });

  test("the durable copy is written when saves change or every ten minutes, not on every refresh", async () => {
    const writes = [];
    const env = { ADMIN_STORE: { put: async (key, body) => writes.push(JSON.parse(body).at), get: async () => null } };
    const store = snapshotStore(env, null);
    const base = { v: 3, complete: true, chain: { logs: [1] }, storedAt: 0 };
    await store.write({ ...base, at: 1000 }, null);
    await store.write({ ...base, at: 1060, storedAt: 1000 }, { ...base, at: 1000, storedAt: 1000 });
    await store.write({ ...base, at: 1700, storedAt: 1000 }, { ...base, at: 1060, storedAt: 1000 });
    await store.write({ ...base, chain: { logs: [1, 2] }, at: 1720, storedAt: 1700 }, { ...base, at: 1700, storedAt: 1700 });
    assert.deepEqual(writes, [1000, 1700, 1720]);
  });
});

describe("history read by a browser", () => {
  const HUB = "0xBAd52264820F196258728ddBd2B6eE9076042b5A";
  const save = { block: HUB_DEPLOY_BLOCK + 5, tx: "0x" + "a".repeat(64), index: 0, kind: "save", owner: "0x" + "1".repeat(40), token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", amount: "2500000" };
  const chain = { hub: HUB, next: HUB_DEPLOY_BLOCK + 100, logs: [save], gaps: [[HUB_DEPLOY_BLOCK, HUB_DEPLOY_BLOCK + 3]], times: { [save.block]: 1_790_000_000, other: "x" } };

  test("is kept only when every log is a well formed StaqHub event before the stated block", () => {
    const accepted = acceptChain(chain);
    assert.equal(accepted.logs.length, 1);
    assert.deepEqual(accepted.times, { [save.block]: 1_790_000_000 });
    assert.equal(acceptChain({ ...chain, hub: "0x" + "2".repeat(40) }), null);
    assert.equal(acceptChain({ ...chain, logs: [{ ...save, amount: "-1" }] }), null);
    assert.equal(acceptChain({ ...chain, logs: [{ ...save, block: chain.next }] }), null);
    assert.equal(acceptChain({ ...chain, logs: [{ ...save, kind: "withdraw" }] }), null);
    assert.equal(acceptChain(null), null);
  });

  test("adds to what the server already had without duplicates, and never moves it backwards", () => {
    const later = { ...save, block: save.block + 50, tx: "0x" + "b".repeat(64) };
    const server = { ...acceptChain(chain), next: HUB_DEPLOY_BLOCK + 20 };
    const merged = mergeChains(server, acceptChain({ ...chain, logs: [save, later] }));
    assert.deepEqual(merged.logs.map((l) => l.tx[2]), ["a", "b"]);
    assert.equal(merged.next, chain.next);
    const ahead = { ...server, next: chain.next + 1000 };
    assert.equal(mergeChains(ahead, acceptChain(chain)), ahead);
  });
});
