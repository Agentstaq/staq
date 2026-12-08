import { buildSnapshot, decide, snapshotStore } from "../../lib/snapshot.js";

const json = (body, state) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json", "X-Snapshot": state } });

export async function onRequestGet({ request, env, waitUntil }) {
  const store = snapshotStore(env, typeof caches === "undefined" ? null : caches.default);
  const force = new URL(request.url).searchParams.has("fresh");
  const current = await store.read();
  const action = decide(current, Math.floor(Date.now() / 1000), force);

  if (action === "serve") return json(current, "fresh");
  if (action === "serve-and-refresh") {
    waitUntil(buildSnapshot(env, current).then((next) => store.write(next, current)).catch((error) => console.log(JSON.stringify({ event: "snapshot_refresh_failed", reason: String(error.message || error) }))));
    return json(current, "stale");
  }
  try {
    const next = await buildSnapshot(env, current);
    waitUntil(store.write(next, current));
    return json(next, "built");
  } catch (error) {
    if (current) return json(current, "stale");
    return new Response(JSON.stringify({ error: String(error.message || error) }), { status: 502, headers: { "Content-Type": "application/json" } });
  }
}
