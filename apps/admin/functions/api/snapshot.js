import { buildSnapshot, decide, snapshotStore } from "../../lib/snapshot.js";

const json = (body, state, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Snapshot": state } });
const reason = (error) => String(error?.message || error);

export async function onRequestGet({ request, env, waitUntil }) {
  const store = snapshotStore(env, typeof caches === "undefined" ? null : caches.default);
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
