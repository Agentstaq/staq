import { HUB, SETTLED_BLOCKS, archiveList, chainHead, completeLogs, createRpc, loadReserves, logSources, mergeHistory, rpcList, scanLogs, unfinishedLogs } from "./chain.js";
import HISTORY from "./history.js";
import { readProducts } from "./products.js";
import { readStatus } from "./status.js";

export const SNAPSHOT_VERSION = 5;
export const FRESH_SECONDS = 60;
export const CATCH_UP_SECONDS = 3;
export const FORCE_FLOOR_SECONDS = 10;
export const DURABLE_EVERY_SECONDS = 600;
export const SCAN_MS = 14000;
export const SCAN_REQUESTS = 20;

const CACHE_KEY = `https://staq-admin.internal/snapshot/v${SNAPSHOT_VERSION}`;
const KV_KEY = `snapshot:v${SNAPSHOT_VERSION}`;

const reasonOf = (error) => String(error?.message || error).slice(0, 300);

async function attempt(work) {
  const started = Date.now();
  try {
    return { value: await work(), error: null, ms: Date.now() - started };
  } catch (error) {
    return { value: null, error: reasonOf(error), ms: Date.now() - started };
  }
}

export function shippedSnapshot(history = HISTORY) {
  return { v: SNAPSHOT_VERSION, at: history.readTo.ts, hub: HUB, head: null, chain: history, behind: null, complete: false, scanError: null, reserves: null, reservesAt: null, reservesError: null, status: null, products: null, storedAt: 0 };
}

export async function buildSnapshot(env, previous, { rpc = createRpc(rpcList(env.BASE_RPC_URL)), archive = createRpc(archiveList(env.BASE_RPC_URL)), sources = logSources(env.BASE_RPC_URL), status = readStatus, products = readProducts, scan = {}, now = () => Math.floor(Date.now() / 1000) } = {}) {
  const base = previous ?? shippedSnapshot();
  const statusWork = attempt(() => status(env));
  const productsWork = attempt(() => products(rpc, base.products));
  const head = await attempt(() => chainHead(rpc));

  let chain = base.chain;
  let scanError = head.error;
  let behind = null;
  let scanMs = 0;
  if (head.value) {
    const target = head.value.number - SETTLED_BLOCKS;
    const scanned = await attempt(() => scanLogs(chain, target, { sources, deadline: Date.now() + SCAN_MS, maxRequests: SCAN_REQUESTS, ...scan }));
    scanMs = scanned.ms;
    chain = scanned.value?.chain ?? chain;
    behind = Math.max(0, target - chain.next + 1);
    scanError = scanned.error || (behind ? scanned.value?.issues.join("; ") || null : null);
    const finished = await attempt(() => completeLogs(rpc, archive, chain));
    chain = finished.value ?? chain;
    scanError = scanError || finished.error;
  }
  const reserves = await attempt(() => loadReserves(rpc, chain.logs));
  const [statusRead, productsRead] = await Promise.all([statusWork, productsWork]);
  const at = now();
  return {
    v: SNAPSHOT_VERSION,
    at,
    hub: HUB,
    rpc: rpc.host?.() ?? null,
    rpcPreferred: rpc.preferred?.() ?? null,
    rpcIssues: rpc.issues?.() ?? [],
    head: head.value ?? base.head,
    chain,
    behind,
    complete: behind === 0 && unfinishedLogs(chain) === 0,
    scanError,
    reserves: reserves.value ?? base.reserves,
    reservesAt: reserves.value ? at : base.reservesAt,
    reservesError: reserves.error,
    status: keepStocks(statusRead.value, base.status, at),
    products: productsRead.value ?? base.products,
    timings: { headMs: head.ms, scanMs, reservesMs: reserves.ms, statusMs: statusRead.ms, productsMs: productsRead.ms },
    storedAt: base.storedAt ?? 0,
  };
}

export function keepStocks(status, previous, at) {
  if (!status) return previous ?? null;
  if (status.stocks?.ok) return { ...status, stocks: { ...status.stocks, readAt: at } };
  const known = previous?.stocks;
  return known?.ok ? { ...status, stocks: { ...known, missed: status.stocks?.error || `HTTP ${status.stocks?.status}` } } : status;
}

export function withHistory(snapshot, history = HISTORY) {
  if (!snapshot) return null;
  return snapshot.chain.next >= history.next ? snapshot : { ...snapshot, chain: mergeHistory(snapshot.chain, history) };
}

export function snapshotStore(env, cache, history = HISTORY) {
  const usable = (body) => (body?.v === SNAPSHOT_VERSION && body.chain?.next ? body : null);
  async function read() {
    const hit = cache ? await cache.match(CACHE_KEY) : null;
    const near = hit ? usable(await hit.json().catch(() => null)) : null;
    if (near) return withHistory(near, history);
    const stored = env.ADMIN_STORE ? usable(await env.ADMIN_STORE.get(KV_KEY, "json").catch(() => null)) : null;
    return withHistory(stored, history);
  }
  return {
    read,
    async write(snapshot, previous) {
      const latest = await read();
      if (latest) snapshot.chain = mergeHistory(latest.chain, snapshot.chain);
      const moved = (previous?.chain?.logs?.length ?? -1) !== snapshot.chain.logs.length || (!!snapshot.behind && previous?.chain?.next !== snapshot.chain.next);
      const durable = env.ADMIN_STORE && (moved || snapshot.at - (previous?.storedAt ?? 0) >= DURABLE_EVERY_SECONDS);
      if (durable) snapshot.storedAt = snapshot.at;
      const body = JSON.stringify(snapshot);
      const writes = [];
      if (cache) writes.push(cache.put(CACHE_KEY, new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=2592000" } })));
      if (durable) writes.push(env.ADMIN_STORE.put(KV_KEY, body));
      await Promise.all(writes);
    },
  };
}

export function decide(snapshot, now, force) {
  if (!snapshot) return "ship-and-refresh";
  const age = now - snapshot.at;
  if (force) return age < FORCE_FLOOR_SECONDS ? "serve" : "build";
  const wait = snapshot.complete || snapshot.behind === null ? FRESH_SECONDS : CATCH_UP_SECONDS;
  return age < wait ? "serve" : "serve-and-refresh";
}
