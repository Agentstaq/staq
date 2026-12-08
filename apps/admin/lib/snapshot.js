import { BLOCKS_PER_STEP, HUB, HUB_DEPLOY_BLOCK, chainHead, createRpc, loadReserves, rpcList, scanLogs } from "./chain.js";
import { readStatus } from "./status.js";

export const SNAPSHOT_VERSION = 3;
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
  const [chain, scanMs] = await timed(() => scanLogs(rpc, previous?.chain, head.number, { limit }));
  const complete = chain.next > head.number;
  const [reserves, reservesMs] = complete ? await timed(() => loadReserves(rpc, chain.logs)).catch((error) => [{ error: String(error.message || error) }, 0]) : [previous?.reserves ?? null, 0];
  const [statusValue, statusMs] = await statusWork;
  return {
    v: SNAPSHOT_VERSION,
    at: Math.floor(Date.now() / 1000),
    hub: HUB,
    rpc: rpc.host?.() ?? null,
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
