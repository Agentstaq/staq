import { count, esc, when } from "./format.js";
import { automaticStockBuys, unpricedText } from "./metrics.js";

const RANK = { ok: 0, off: 1, warn: 2, bad: 3 };
const lower = (a) => String(a || "").toLowerCase();

export function buildHealth(state) {
  const items = [];
  const s = state.status;
  if (s) {
    const api = s.api;
    const body = api.body || {};
    const up = api.ok && body.status === "ok";
    items.push({
      key: "api",
      title: "Public API",
      kind: !up ? "bad" : api.ms > 3000 ? "warn" : "ok",
      short: !up ? (api.status ? `HTTP ${api.status}` : "Down") : `${api.ms} ms`,
      detail: `api.agentstaq.xyz · signing ${body.signingAvailable ? "on" : "off"} · pinned addresses ${body.pinnedAddresses?.ok ? "verified" : "NOT verified"}${api.error ? ` · ${esc(api.error)}` : ""}`,
      metric: "api",
    });
    items.push({
      key: "served",
      title: "Serving the API",
      kind: !api.servedBy ? "off" : api.servedBy === "unknown" ? "warn" : "ok",
      short: api.servedBy === "railway" ? "Railway" : api.servedBy === "cloudflare" ? "Self-host" : "Unknown",
      detail: api.servedBy === "railway" ? "Railway answered api.agentstaq.xyz (x-railway-request-id present)." : api.servedBy === "cloudflare" ? "Answered through the Cloudflare tunnel, so a self-hosted node is serving." : "Could not tell from the response headers.",
    });
    if (s.railway) {
      const r = s.railway;
      const ok = r.ok && r.body?.status === "ok";
      items.push({ key: "railway", title: "Railway", kind: ok ? "ok" : "bad", short: ok ? `${r.ms} ms` : r.status ? `HTTP ${r.status}` : "Down", detail: `Checked directly at its service domain${r.error ? ` · ${esc(r.error)}` : ""}.` });
    } else {
      items.push({ key: "railway", title: "Railway", kind: "off", short: "Not set", detail: "Set RAILWAY_HEALTH_URL on the admin site to check Railway directly." });
    }
    const hub = body.hubAddress || state.hub;
    const same = lower(hub) === lower(state.hub);
    items.push({ key: "hub", title: "StaqHub", kind: same ? "ok" : "warn", short: same ? "Matches" : "Changed", detail: same ? `The API uses the v2 hub this page reads.` : `The API reports ${esc(hub)}, not the hub this page reads (${esc(state.hub)}).` });
    const vault = s.morpho?.body?.data?.vaultByAddress;
    items.push({ key: "morpho", title: "Morpho API", kind: vault ? "ok" : "warn", short: vault ? `${s.morpho.ms} ms` : "No answer", detail: vault ? `${esc(vault.name)} rates and history` : esc(s.morpho?.error || "The vault could not be read.") });
    const ci = s.ci;
    if (ci?.ok && ci.runs?.length) {
      const latest = ci.runs.find((run) => run.name === "CI") || ci.runs[0];
      const kind = latest.status !== "completed" ? "warn" : latest.conclusion === "success" ? "ok" : latest.conclusion === "skipped" || latest.conclusion === "cancelled" ? "off" : "bad";
      items.push({ key: "ci", title: "CI on master", kind, short: latest.status !== "completed" ? "Running" : latest.conclusion, detail: `${esc(latest.name)} · ${esc(latest.sha)}` });
    } else {
      items.push({ key: "ci", title: "CI on master", kind: "off", short: "No answer", detail: `GitHub said: ${esc(ci?.error || (ci?.status ? `HTTP ${ci.status}` : "no runs"))}` });
    }
    const buying = automaticStockBuys(s.stocks);
    items.push({
      key: "stocks",
      title: "Automatic stock buys",
      kind: { on: "ok", paused: "warn", off: "off", unknown: "warn" }[buying.state],
      short: { on: "On", paused: "Paused", off: "Off", unknown: "Unknown" }[buying.state],
      detail: `${esc(unpricedText(buying))}${esc(buying.reason)}`,
    });
  }
  const op = state.reserves?.operator;
  if (op) {
    const kind = op.eth == null ? "off" : op.eth < 0.00002 ? "bad" : op.eth < 0.0002 ? "warn" : "ok";
    items.push({ key: "gas", title: "Operator gas", kind, short: op.eth == null ? "Unknown" : `${op.eth.toFixed(5)} ETH`, detail: `Pays for vault deposits. Warns under 0.0002 ETH.`, gas: op });
  }
  if (state.head) {
    const lag = Math.max(0, Math.round(state.head.seenAt - state.head.ts));
    const fellBack = state.rpcPreferred && state.rpc && state.rpcPreferred !== state.rpc;
    const issues = (state.rpcIssues || []).map((line) => `<br><span class="muted small">${esc(line)}</span>`).join("");
    const kind = lag >= 60 || fellBack ? "warn" : "ok";
    const short = lag >= 60 ? `${lag}s behind` : fellBack ? "Fallback" : "Live";
    const detail = `Block ${count(state.head.number)} · read through ${esc(state.rpc || "")}${fellBack ? ` because ${esc(state.rpcPreferred)} refused` : ""}${issues}`;
    items.push({ key: "rpc", title: "Base RPC", kind, short, detail, metric: "rpc" });
  }
  if (state.reading) {
    const { complete, readTo, error } = state.reading;
    items.push({
      key: "coverage",
      title: "Save history",
      kind: complete || !error ? "ok" : "warn",
      short: complete ? "Complete" : "Catching up",
      detail: complete ? "Every block since StaqHub went live on 19 Sep 2026 is read." : `Everything up to ${readTo ? esc(when(readTo.ts)) : "the last stored block"} is counted. ${error ? `Newer blocks: ${esc(error)}` : "Reading the newest blocks now."}`,
    });
  }
  const worst = items.reduce((w, item) => (RANK[item.kind] > RANK[w] ? item.kind : w), "ok");
  const problems = items.filter((item) => item.kind === "bad" || item.kind === "warn");
  const summary = !items.length ? "Checking…" : problems.length ? `${problems.length} need${problems.length === 1 ? "s" : ""} attention: ${problems.map((p) => p.title).join(", ")}` : "Everything is answering normally";
  return { items, worst, summary, problems };
}
