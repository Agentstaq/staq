import { buildSnapshot, decide, shippedSnapshot, snapshotStore } from "../../lib/snapshot.js";

const json = (body, state, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Snapshot": state } });

const REFRESH_LIMIT_MS = 30000;
let refreshingSince = 0;

export async function onRequestGet({ request, env, waitUntil }) {
  const store = snapshotStore(env, typeof caches === "undefined" ? null : caches.default);
  const force = new URL(request.url).searchParams.has("fresh");
  const current = await store.read();
  const action = decide(current, Math.floor(Date.now() / 1000), force);
  if (action === "serve") return json(current, current.complete ? "fresh" : "stale");

  const build = async () => {
    const next = await buildSnapshot(env, current);
    await store.write(next, current);
    return next;
  };
  const failed = (error) => console.log(JSON.stringify({ event: "snapshot_refresh_failed", reason: String(error?.message || error) }));
  if (action === "build") {
    try {
      return json(await build(), "built");
    } catch (error) {
      failed(error);
      return json(current, "stale");
    }
  }
  if (Date.now() - refreshingSince > REFRESH_LIMIT_MS) {
    refreshingSince = Date.now();
    waitUntil(
      build()
        .catch(failed)
        .finally(() => (refreshingSince = 0)),
    );
  }
  return json(current ?? shippedSnapshot(), current ? "stale" : "shipped");
}
