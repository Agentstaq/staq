import { BLOCKS_PER_STEP, HUB, HUB_DEPLOY_BLOCK, chainHead, createRpc, healGaps, loadReserves, rpcList, scanLogs } from "../site/js/chain.js";

const MAX_SUBMITTED_LOGS = 100000;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const TX_HASH = /^0x[0-9a-f]{64}$/;
const UINT = /^\d{1,78}$/;
const isBlock = (n, below) => Number.isInteger(n) && n >= HUB_DEPLOY_BLOCK && n < below;
import { readStatus } from "./status.js";

export const SNAPSHOT_VERSION = 4;
export const FRESH_SECONDS = 60;
export const FORCE_FLOOR_SECONDS = 10;
export const DURABLE_EVERY_SECONDS = 600;

const CACHE_KEY = `https://staq-admin.internal/snapshot/v${SNAPSHOT_VERSION}`;
const KV_KEY = `snapshot:v${SNAPSHOT_VERSION}`;

const timed = async (work) => {
  const started = Date.now();
  const value = await work();
  return [value, Date.now() - started];
};

export async function buildSnapshot(env, previous, { rpc = createRpc(rpcList(env.BASE_RPC_URL)), status = readStatus, limit = BLOCKS_PER_STEP } = {}) {
  const statusWork = timed(() => status(env)).catch((error) => [{ error: String(error.message || error) }, 0]);
  const [head, headMs] = await timed(() => chainHead(rpc));
  const [scanned, scanMs] = await timed(() => scanLogs(rpc, previous?.chain, head.number, { limit }));
  const complete = scanned.next > head.number;
  let healError = null;
  const chain = complete
    ? await healGaps(rpc, scanned, { limit }).catch((error) => {
        healError = String(error.message || error);
        return scanned;
      })
    : scanned;
  const [reserves, reservesMs] = complete ? await timed(() => loadReserves(rpc, chain.logs)).catch((error) => [{ error: String(error.message || error) }, 0]) : [previous?.reserves ?? null, 0];
  const [statusValue, statusMs] = await statusWork;
  return {
    v: SNAPSHOT_VERSION,
    at: Math.floor(Date.now() / 1000),
    hub: HUB,
    rpc: rpc.host?.() ?? null,
    rpcPreferred: rpc.preferred?.() ?? null,
    rpcIssues: rpc.issues?.() ?? [],
    healError,
    head,
    complete,
    progress: complete ? 1 : Math.min(1, (chain.next - HUB_DEPLOY_BLOCK) / (head.number + 1 - HUB_DEPLOY_BLOCK)),
    chain,
    reserves: reserves?.error ? previous?.reserves ?? null : reserves,
    reservesError: reserves?.error || null,
    status: statusValue?.error ? previous?.status ?? null : statusValue,
    timings: { headMs, scanMs, reservesMs, statusMs, rpcMs: headMs },
    storedAt: previous?.storedAt ?? 0,
  };
}

export function snapshotStore(env, cache) {
  return {
    async read() {
      const hit = cache ? await cache.match(CACHE_KEY) : null;
      if (hit) {
        const body = await hit.json().catch(() => null);
        if (body?.v === SNAPSHOT_VERSION) return body;
      }
      if (env.ADMIN_STORE) {
        const stored = await env.ADMIN_STORE.get(KV_KEY, "json");
        if (stored?.v === SNAPSHOT_VERSION) return stored;
      }
      return null;
    },
    async write(snapshot, previous) {
      const logsChanged = (previous?.chain?.logs?.length ?? -1) !== snapshot.chain.logs.length;
      const durable = env.ADMIN_STORE && (logsChanged || !snapshot.complete || !previous?.complete || snapshot.at - (previous?.storedAt ?? 0) >= DURABLE_EVERY_SECONDS);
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
  if (!snapshot || !snapshot.complete) return "build";
  const age = now - snapshot.at;
  if (force) return age < FORCE_FLOOR_SECONDS ? "serve" : "build";
  return age < FRESH_SECONDS ? "serve" : "serve-and-refresh";
}

function acceptLog(log, below) {
  if (!log || !isBlock(log.block, below) || !TX_HASH.test(String(log.tx).toLowerCase()) || !Number.isInteger(log.index) || log.index < 0) return null;
  const owner = String(log.owner).toLowerCase();
  if (!ADDRESS.test(owner)) return null;
  const base = { block: log.block, tx: String(log.tx).toLowerCase(), index: log.index, owner };
  if (log.kind === "save") {
    const token = String(log.token).toLowerCase();
    return ADDRESS.test(token) && UINT.test(String(log.amount)) ? { ...base, kind: "save", token, amount: String(log.amount) } : null;
  }
  if (log.kind === "reserve") {
    const reserve = String(log.reserve).toLowerCase();
    return ADDRESS.test(reserve) ? { ...base, kind: "reserve", reserve } : null;
  }
  return null;
}

export function acceptChain(input) {
  if (!input || String(input.hub).toLowerCase() !== HUB.toLowerCase() || !Number.isInteger(input.next) || input.next <= HUB_DEPLOY_BLOCK) return null;
  if (!Array.isArray(input.logs) || input.logs.length > MAX_SUBMITTED_LOGS || !Array.isArray(input.gaps)) return null;
  const logs = input.logs.map((log) => acceptLog(log, input.next));
  if (logs.includes(null)) return null;
  const gaps = input.gaps.filter((gap) => Array.isArray(gap) && isBlock(gap[0], input.next) && isBlock(gap[1], input.next) && gap[0] <= gap[1]).map(([from, to]) => [from, to]);
  const times = {};
  for (const log of logs) {
    const ts = input.times?.[log.block];
    if (Number.isInteger(ts) && ts > 0) times[log.block] = ts;
  }
  return { hub: HUB, next: input.next, logs, gaps, times };
}

export function mergeChains(current, submitted) {
  if (current && current.next > submitted.next) return current;
  const byKey = new Map();
  for (const log of [...(current?.logs ?? []), ...submitted.logs]) byKey.set(`${log.tx}:${log.index}`, log);
  const logs = [...byKey.values()].sort((a, b) => a.block - b.block || a.index - b.index);
  return { ...submitted, logs, times: { ...(current?.times ?? {}), ...submitted.times } };
}
