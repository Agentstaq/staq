import { sparkline } from "../charts.js";
import { ago, esc, when } from "../format.js";
import { addressLink, sourceNote, icon, skeleton, statusPill } from "../ui.js";

export const meta = { title: "System", sub: "Live checks, run each time the page refreshes", usesRange: false };

const BANNER = {
  ok: "All systems normal",
  off: "All systems normal",
  warn: "Something needs a look",
  bad: "Something is down",
};

export function render(root, ctx) {
  const { health, latency, status, me } = ctx;
  const apiHistory = latency.map((p) => p.api).filter((v) => typeof v === "number");
  const gasItem = health.items.find((item) => item.key === "gas");
  const gasShare = gasItem?.gas?.eth != null ? Math.min(1, gasItem.gas.eth / 0.002) : 0;
  const ci = status?.ci;
  const auto = ctx.products?.autoSave;

  root.innerHTML = `
  <section class="banner ${health.worst} rise" style="--i:0" role="status">
    <span class="pulse" aria-hidden="true"></span>
    <div><b>${esc(BANNER[health.worst] || "Checking…")}</b><span>${esc(health.summary)}</span></div>
    <span class="muted small">${status ? `Checked ${esc(ago(Date.parse(status.checkedAt) / 1000))}` : ""}</span>
  </section>

  <div class="health-grid">
    ${
      health.items.length
        ? health.items
            .map(
              (item, i) => `<article class="hc rise ${item.kind}" style="--i:${i + 1}">
      <div class="hc-top"><span class="hc-title">${esc(item.title)}</span>${statusPill(item.kind, item.short)}</div>
      <p class="hc-detail">${item.detail}</p>
      ${item.metric === "api" && apiHistory.length > 1 ? `<div class="hc-spark">${sparkline(apiHistory.slice(-30), { width: 220, height: 36 })}<span class="muted small">response time, last ${apiHistory.slice(-30).length} checks</span></div>` : ""}
      ${item.gas ? `<div class="meter ${item.kind}" role="meter" aria-valuemin="0" aria-valuemax="0.002" aria-valuenow="${item.gas.eth ?? 0}" aria-label="Operator gas"><i style="--w:${(gasShare * 100).toFixed(1)}%"></i></div><p class="hc-detail">${addressLink(item.gas.address)}</p>` : ""}
    </article>`,
            )
            .join("")
        : [0, 1, 2, 3].map((i) => `<article class="hc rise" style="--i:${i}">${skeleton(3)}</article>`).join("")
    }
  </div>

  <div class="grid-2 wide-left">
    <section class="card rise" style="--i:10">
      <header class="card-head"><div><h3>CI on master</h3><p class="card-sub">The last runs GitHub reported</p></div><a class="text-link" href="https://github.com/Agentstaq/staq/actions" target="_blank" rel="noopener">Actions ${icon("external", 13)}</a></header>
      <ol class="timeline">${
        ci?.ok
          ? ci.runs
              .map((run, i) => {
                const kind = run.status !== "completed" ? "warn" : run.conclusion === "success" ? "ok" : run.conclusion === "skipped" || run.conclusion === "cancelled" ? "off" : "bad";
                return `<li class="tl rise ${kind}" style="--i:${i}"><span class="tl-dot" aria-hidden="true"></span><div class="tl-main"><a href="${esc(run.url)}" target="_blank" rel="noopener">${esc(run.title || run.name)}</a><span class="muted small">${esc(run.name)} · <span class="mono">${esc(run.sha)}</span> · ${esc(ago(Date.parse(run.at) / 1000))}</span></div>${statusPill(kind, run.status !== "completed" ? run.status : run.conclusion)}</li>`;
              })
              .join("")
          : `<li class="muted">GitHub said: ${esc(ci?.error || (ci?.status ? `HTTP ${ci.status}` : "nothing yet"))}</li>`
      }</ol>
    </section>
    <div class="side-stack">
    <section class="card rise" style="--i:11">
      <header class="card-head"><div><h3>AutoSave contract</h3><p class="card-sub">Deployed on Base, not in use yet. No agent is told to use it.</p></div>${statusPill("off", ctx.autoSaves.length ? "Used" : "Not in use")}</header>
      <dl class="facts">
        <div><dt>Contract</dt><dd>${addressLink("0x0d7f4e148bc37AC36a722A2E5B10585050141e93")}</dd></div>
        <div><dt>Saves made</dt><dd>${ctx.autoSaves.length}</dd></div>
        <div><dt>Operator</dt><dd>${addressLink(auto?.data?.operator)}</dd></div>
        <div><dt>Operator holds</dt><dd>${auto?.data ? `${auto.data.operatorEth.toFixed(6)} ETH` : "–"}</dd></div>
        <div><dt>Source</dt><dd>${sourceNote(auto, "Base")}</dd></div>
      </dl>
    </section>
    <section class="card rise" style="--i:12">
      <header class="card-head"><div><h3>Your session</h3><p class="card-sub">Signed in with Google</p></div></header>
      <dl class="facts">
        <div><dt>Account</dt><dd class="mono">${esc(me?.email || "")}</dd></div>
        <div><dt>Expires</dt><dd>${me?.expiresAt ? esc(when(me.expiresAt)) : "–"}</dd></div>
        <div><dt>Access</dt><dd>Read-only. Checked against the admin list on every request.</dd></div>
      </dl>
      <form method="post" action="/auth/signout"><button class="ghost-btn full" type="submit">${icon("out", 15)} Sign out</button></form>
    </section>
    </div>
  </div>`;
}
