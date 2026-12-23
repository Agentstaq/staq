import { barChart, countUp, heatmap } from "../charts.js";
import { ago, count, esc, money, when } from "../format.js";
import { activeSavers, change, periodStats, productTotals, sizeHistogram, topSavers, weekHourGrid } from "../metrics.js";
import { COLORS, bindTableToggles, chartCard, dataTable, SMALL_COUNT, countDelta, delta, emptyState, icon, tile, txLink, walletLink } from "../ui.js";

export const meta = { title: "Savings", sub: "Every save StaqHub has recorded since launch", usesRange: true, needsSaves: true };

const PAGE = 20;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
let query = "";
let page = 0;

const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

export function render(root, ctx) {
  const { saves, window, now, setups } = ctx;
  const all = productTotals(ctx);
  const inRange = saves.filter((s) => s.ts >= window.start && s.ts < window.end);
  const { current, previous } = periodStats(saves, window);
  const bins = sizeHistogram(inRange);
  const grid = weekHourGrid(saves, window, new Date().getTimezoneOffset());
  const leaders = topSavers(inRange, 8);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  root.innerHTML = `
  <div class="tiles six">
    ${tile({ id: "s-saved", label: "Saved", sub: (Math.min(current.saves, previous.saves) >= SMALL_COUNT ? delta(change(current.usd, previous.usd)) : `<span class="muted">${money(previous.usd)} in the previous period</span>`), star: true, i: 0 })}
    ${tile({ id: "s-count", label: "Saves", sub: countDelta(current.saves, previous.saves, change(current.saves, previous.saves)), i: 1 })}
    ${tile({ id: "s-avg", label: "Average save", sub: `median ${money(current.median)}`, i: 2 })}
    ${tile({ id: "s-weekly", label: "Weekly active savers", sub: `${count(activeSavers(saves, now, 30))} in the last 30 days`, i: 3 })}
    ${tile({ id: "s-all", label: "Savers, all time", sub: `${count(all.saversOutside)} outside the team`, i: 4 })}
    ${tile({ id: "s-coded", label: "Saves with our builder code", sub: `of ${count(all.codeChecked)} saves. Agents started adding it on 10 Dec`, i: 5 })}
  </div>

  <div class="grid-2">
    ${chartCard({
      id: "c-sizes",
      title: "Save sizes",
      sub: `How big each save was, ${window.label.toLowerCase()}`,
      i: 5,
      table: dataTable(
        [{ key: "bin", label: "Size" }, { key: "n", label: "Saves", num: true }, { key: "usd", label: "Saved", num: true }],
        bins.map((b) => ({ bin: esc(b.label), n: count(b.saves), usd: money(b.usd) })),
      ),
    })}
    <section class="card rise" style="--i:6">
      <header class="card-head"><div><h3>Top savers</h3><p class="card-sub">By dollars saved, ${esc(window.label.toLowerCase())}</p></div></header>
      <ol class="leaders" id="leaders"></ol>
    </section>
  </div>

  <section class="card rise" style="--i:7">
    <header class="card-head"><div><h3>When people save</h3><p class="card-sub">Saves by weekday and hour, ${esc(window.label.toLowerCase())}, in ${esc(zone)}</p></div>
      <div class="heat-scale" aria-hidden="true"><span>Fewer</span>${[1, 2, 3, 4, 5].map((s) => `<i class="heat-cell s${s}"></i>`).join("")}<span>More</span></div></header>
    <div class="heat" id="c-heat" role="img"></div>
  </section>

  <section class="card rise" style="--i:8">
    <header class="card-head"><div><h3>All saves</h3><p class="card-sub" id="ledger-sub"></p></div>
      <label class="search">${icon("search", 15)}<input id="ledger-q" type="search" placeholder="Filter by wallet or tx" autocomplete="off" spellcheck="false"></label></header>
    <div id="ledger"></div>
    <div class="pager" id="pager"></div>
  </section>`;

  countUp(root.querySelector("#s-saved"), current.usd, money);
  countUp(root.querySelector("#s-count"), current.saves, count);
  countUp(root.querySelector("#s-avg"), current.average, money);
  countUp(root.querySelector("#s-weekly"), activeSavers(saves, now, 7), count);
  countUp(root.querySelector("#s-coded"), all.coded, count);
  countUp(root.querySelector("#s-all"), new Set(saves.map((s) => s.owner)).size, count);

  barChart(
    root.querySelector("#c-sizes"),
    {
      label: "Number of saves by size",
      format: count,
      axisFormat: count,
      integer: true,
      allLabels: true,
      series: [{ key: "saves", label: "", color: COLORS.primary }],
      bars: bins.map((b) => ({ label: b.label, values: { saves: b.saves }, extra: [`${money(b.usd)} saved`] })),
    },
    ctx.animate,
  );

  heatmap(root.querySelector("#c-heat"), {
    grid,
    rows: DAYS,
    columns: HOURS,
    label: "Saves by weekday and hour",
    format: (v) => `${count(v)} save${v === 1 ? "" : "s"}`,
  });

  const top = leaders[0]?.usd || 1;
  root.querySelector("#leaders").innerHTML = leaders.length
    ? leaders
        .map((l, i) => `<li class="leader rise" style="--i:${i}"><span class="rank">${i + 1}</span><div class="leader-main"><div class="leader-line">${walletLink(l.owner)}<b>${money(l.usd)}</b></div><div class="leader-bar"><i style="--w:${((l.usd / top) * 100).toFixed(2)}%"></i></div><div class="muted small">${count(l.saves)} save${l.saves === 1 ? "" : "s"} · last ${esc(ago(l.last))}</div></div></li>`)
        .join("")
    : `<li>${emptyState("No savers in this range", "Pick a longer range above.")}</li>`;

  const sorted = [...inRange].sort((a, b) => b.ts - a.ts || b.block - a.block);
  const drawLedger = () => {
    const q = query.trim().toLowerCase();
    const rows = q ? sorted.filter((s) => s.owner.includes(q) || s.tx.toLowerCase().includes(q)) : sorted;
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    page = Math.min(page, pages - 1);
    const slice = rows.slice(page * PAGE, page * PAGE + PAGE);
    root.querySelector("#ledger-sub").textContent = `${count(rows.length)} of ${count(sorted.length)} saves in ${window.label.toLowerCase()}. ${count(setups.length)} setup transactions of a fraction of a cent are left out.`;
    root.querySelector("#ledger").innerHTML = slice.length
      ? `<div class="table-wrap"><table class="ledger"><thead><tr><th>When</th><th>Wallet</th><th class="num">Amount</th><th>Asset</th><th>Transaction</th></tr></thead><tbody>${slice
          .map((s, i) => `<tr class="row-in" style="--i:${i}"><td>${esc(when(s.ts))} <span class="muted">${esc(ago(s.ts))}</span></td><td>${walletLink(s.owner)}</td><td class="num"><b>${s.eth ? s.eth.toFixed(6) : money(s.usd)}</b></td><td><span class="asset ${s.eth ? "eth" : "usdc"}">${s.eth ? "ETH" : s.token === "usdc" ? "USDC" : "Token"}</span></td><td>${txLink(s.tx)}</td></tr>`)
          .join("")}</tbody></table></div>`
      : emptyState(q ? "No match" : "No saves in this range", q ? "Nothing matches that wallet or transaction." : "Pick a longer range above.");
    root.querySelector("#pager").innerHTML =
      pages > 1
        ? `<button type="button" class="ghost-btn" data-go="-1" ${page === 0 ? "disabled" : ""}>Newer</button><span class="muted">Page ${page + 1} of ${pages}</span><button type="button" class="ghost-btn" data-go="1" ${page >= pages - 1 ? "disabled" : ""}>Older</button>`
        : "";
  };
  root.querySelector("#ledger-q").value = query;
  root.querySelector("#ledger-q").addEventListener("input", (event) => {
    query = event.target.value;
    page = 0;
    drawLedger();
  });
  root.querySelector("#pager").addEventListener("click", (event) => {
    const go = Number(event.target.closest("[data-go]")?.dataset.go || 0);
    if (!go) return;
    page += go;
    drawLedger();
  });
  drawLedger();
  bindTableToggles(root);
}
