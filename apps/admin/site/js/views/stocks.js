import { count, esc, money } from "../format.js";
import { COLORS, addressLink, emptyState, legend, skeleton, statusPill } from "../ui.js";

export const meta = { title: "Stocks", sub: "The STAQ index, from GET /v1/stocks", usesRange: false };

const bps = (n) => `${(n / 100).toFixed(n % 100 ? 2 : 0)}%`;

export function render(root, ctx) {
  const st = ctx.status?.stocks;
  if (!st) {
    root.innerHTML = `<section class="card rise">${skeleton(6)}</section>`;
    return;
  }
  if (!st.ok) {
    root.innerHTML = `<section class="card rise">${emptyState("Couldn't read the index", `GET /v1/stocks answered ${esc(st.error || `HTTP ${st.status}`)}${st.body?.error ? ` (${esc(st.body.error)})` : ""}.`)}</section>`;
    return;
  }
  const body = st.body || {};
  if (!body.index) {
    root.innerHTML = `<section class="card stocks-off rise">${emptyState(
      "The index isn't live yet",
      "<code>/v1/stocks</code> returns no index, so every save goes to Morpho. Once <code>STAQ_INDEX_ADDRESS</code> is set on the API and the chain shows STAQ launched it, its stocks, weights and value show here.",
    )}</section>`;
    return;
  }
  const stocks = Array.isArray(body.stocks) ? body.stocks : [];
  const total = stocks.reduce((sum, s) => sum + (s.valueUsdMicros ? Number(s.valueUsdMicros) / 1e6 : 0), 0);
  const widest = Math.max(1, ...stocks.map((s) => Math.max(s.weightBps || 0, s.targetBps || 0)));

  root.innerHTML = `
  <div class="tiles">
    <div class="tile star rise" style="--i:0"><div class="tile-label">Index</div><div class="tile-value small">${addressLink(body.index)}</div><div class="tile-sub">${body.complete ? statusPill("ok", "Every stock priced") : statusPill("warn", "Some stocks unpriced")}</div></div>
    <div class="tile rise" style="--i:1"><div class="tile-label">Share price</div><div class="tile-value">${body.sharePriceUsdMicros ? money(Number(body.sharePriceUsdMicros) / 1e6) : "–"}</div><div class="tile-sub">only when every stock is priced</div></div>
    <div class="tile rise" style="--i:2"><div class="tile-label">Stocks held</div><div class="tile-value">${count(stocks.length)}</div><div class="tile-sub">${total ? `${money(total)} in all` : ""}</div></div>
  </div>
  <section class="card rise" style="--i:3">
    <header class="card-head"><div><h3>Weight against target</h3><p class="card-sub">How far each stock has drifted from its target share</p></div>${legend([{ label: "Weight now", color: COLORS.first }, { label: "Target", color: "var(--ink)" }], "line")}</header>
    <ol class="weights">${stocks
      .map(
        (s, i) => `<li class="weight rise" style="--i:${i}"><div class="weight-name"><b>${esc(s.symbol || "?")}</b>${addressLink(s.token)}</div><div class="weight-track" role="img" aria-label="${esc(`${s.symbol || s.token}: weight ${bps(s.weightBps)}, target ${bps(s.targetBps)}`)}"><i class="weight-fill" style="--w:${((s.weightBps / widest) * 100).toFixed(2)}%;--c:${COLORS.first}"></i><i class="weight-target" style="--x:${((s.targetBps / widest) * 100).toFixed(2)}%"></i></div><div class="weight-num"><b>${bps(s.weightBps)}</b><span class="muted small">target ${bps(s.targetBps)}</span></div><div class="weight-status">${statusPill(s.status === "active" || s.status === "ok" ? "ok" : s.status === "unknown" ? "off" : "warn", s.status)}</div></li>`,
      )
      .join("")}</ol>
  </section>`;
}
