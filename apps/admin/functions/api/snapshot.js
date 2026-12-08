import { acceptChain, buildSnapshot, decide, mergeChains, snapshotStore } from "../../lib/snapshot.js";

const MAX_BACKFILL_BYTES = 4_000_000;

const json = (body, state, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Snapshot": state } });
const reason = (error) => String(error?.message || error);
const storeFor = (env) => snapshotStore(env, typeof caches === "undefined" ? null : caches.default);

export async function onRequestGet({ request, env, waitUntil }) {
  const store = storeFor(env);
  const force = new URL(request.url).searchParams.has("fresh");
  const current = await store.read();
  const action = decide(current, Math.floor(Date.now() / 1000), force);

  if (action === "serve") return json(current, "fresh");
  if (action === "serve-and-refresh") {
    waitUntil(buildSnapshot(env, current).then((next) => store.write(next, current)).catch((error) => console.log(JSON.stringify({ event: "snapshot_refresh_failed", reason: reason(error) }))));
    return json(current, "stale");
  }
  try {
    const next = await buildSnapshot(env, current);
    await store.write(next, current);
    return json(next, next.complete ? "built" : "partial");
  } catch (error) {
    console.log(JSON.stringify({ event: "snapshot_build_failed", reason: reason(error) }));
    if (current) return json({ ...current, buildError: reason(error) }, "stale");
    return json({ error: reason(error) }, "failed", 503);
  }
}

export async function onRequestPost({ request, env, data }) {
  if (request.headers.get("Sec-Fetch-Site") !== "same-origin") return json({ error: "Forbidden" }, "refused", 403);
  if (Number(request.headers.get("Content-Length") || 0) > MAX_BACKFILL_BYTES) return json({ error: "Too large" }, "refused", 413);
  const submitted = acceptChain(await request.json().catch(() => null));
  if (!submitted) return json({ error: "That history isn't in the expected shape." }, "refused", 400);
  const store = storeFor(env);
  const current = await store.read();
  const chain = mergeChains(current?.chain, submitted);
  console.log(JSON.stringify({ event: "snapshot_backfill", admin: data?.admin?.email ?? null, next: submitted.next, logs: submitted.logs.length }));
  try {
    const next = await buildSnapshot(env, { ...(current ?? {}), chain, complete: false });
    await store.write(next, current);
    return json(next, next.complete ? "built" : "partial");
  } catch (error) {
    return json({ error: reason(error) }, "failed", 503);
  }
}
