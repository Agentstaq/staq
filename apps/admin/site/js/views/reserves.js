import { countUp, segmentedBar } from "../charts.js";
import { count, dayLabel, esc, money, pct, when } from "../format.js";
import { reserveTotals, stockSaves } from "../metrics.js";
import { COLORS, addressLink, emptyState, legend, skeleton, tile, walletLink } from "../ui.js";

export const meta = { title: "Reserves", sub: "Every reserve StaqHub created, read live from Base", usesRange: false };

const COLUMNS = [
  { key: "owner", label: "Owner" },
  { key: "createdAt", label: "Set up" },
  { key: "reserve", label: "Reserve" },
  { key: "split", label: "Split", sortable: false },
  { key: "idle", label: "Idle", num: true },
  { key: "inVault", label: "In Morpho", num: true },
  { key: "stocks", label: "$DOZEN", num: true },
  { key: "earned", label: "Yield held", num: true },
  { key: "total", label: "USDC total", num: true },
];

export function render(root, ctx) {
  const data = ctx.reserves;
  if (!data) {
    root.innerHTML = `<div class="tiles">${[0, 1, 2, 3, 4].map((i) => `<div class="tile rise" style="--i:${i}">${skeleton(2)}</div>`).join("")}</div><section class="card rise" style="--i:5">${skeleton(6)}</section>`;
    return;
  }
  const totals = reserveTotals(data.rows);
  const rows = data.rows.map((r) => ({ ...r, total: r.idle + r.inVault, earned: r.hasPrincipal && r.inVault ? Math.max(0, r.inVault - r.principal) : null }));
  const fee = data.fee;
  const stocks = stockSaves({ rows: data.rows, arrivals: ctx.stockArrivals, navPerShare: ctx.products?.index?.data?.navPerShareUsd });
  const asOf = ctx.reservesAt ? `Balances read ${when(ctx.reservesAt)}${ctx.reservesError ? ", the latest read failed" : ""}. ` : "";

  root.innerHTML = `
  <div class="tiles">
    ${tile({ id: "r-count", label: "Reserves set up", sub: "since StaqHub went live", i: 0 })}
    ${tile({ id: "r-held", label: "USDC in reserves", sub: `${count(totals.funded)} of ${count(totals.count)} funded`, star: true, i: 0 })}
    ${tile({ id: "r-vault", label: "Earning on Morpho", sub: totals.held ? `${pct(totals.inVault / totals.held, 0)} of everything held` : "", i: 1 })}
    ${tile({ id: "r-idle", label: "Idle USDC", sub: "waiting to be put to work", i: 2 })}
    ${tile({ id: "r-earned", label: "Yield held now", sub: "vault value minus principal", i: 3 })}
    ${tile({ id: "r-stocks", label: "$DOZEN in reserves", sub: stocks.shares ? `${stocks.usd == null ? "value not read" : money(stocks.usd)} across ${count(stocks.reserves)}` : "no reserve holds any yet", i: 3 })}
    ${tile({ id: "r-principal", label: "Principal in vaults", sub: `${count(data.vaults.length)} vault${data.vaults.length === 1 ? "" : "s"} allowed`, i: 4 })}
  </div>

  <section class="card rise" style="--i:5">
    <header class="card-head"><div><h3>Reserves</h3><p class="card-sub">${esc(asOf)}USDC sent straight to a reserve shows here but is not counted as a save.</p></div>${legend([{ label: "In Morpho", color: COLORS.first }, { label: "Idle", color: COLORS.second }])}</header>
    <div id="reserve-table"></div>
  </section>

  <div class="grid-2">
    <section class="card rise" style="--i:6">
      <header class="card-head"><div><h3>STAQ fee</h3><p class="card-sub">Taken only from yield, never from principal</p></div></header>
      <dl class="facts">
        <div><dt>Fee on gains</dt><dd>${fee?.bps == null ? "–" : `${fee.bps / 100}%`}</dd></div>
        <div><dt>Fee config</dt><dd>${addressLink(fee?.config)}</dd></div>
        <div><dt>Recipient</dt><dd>${addressLink(fee?.recipient)}</dd></div>
        <div><dt>Recipient holds</dt><dd>${fee?.recipientUsdc == null ? "–" : money(fee.recipientUsdc)}</dd></div>
      </dl>
    </section>
    <section class="card rise" style="--i:7">
      <header class="card-head"><div><h3>Vault allowlist</h3><p class="card-sub">The only places a reserve can deposit</p></div></header>
      <dl class="facts">${data.vaults.length ? data.vaults.map((v, i) => `<div><dt>Vault ${i + 1}</dt><dd>${addressLink(v, { short: false })}</dd></div>`).join("") : `<div><dt>Vaults</dt><dd>None read</dd></div>`}
        <div><dt>Operator</dt><dd>${addressLink(data.operator?.address)}</dd></div></dl>
    </section>
  </div>`;

  countUp(root.querySelector("#r-count"), totals.count, count);
  countUp(root.querySelector("#r-stocks"), stocks.shares, (v) => (v ? v.toFixed(4) : "0"));
  countUp(root.querySelector("#r-held"), totals.held, money);
  countUp(root.querySelector("#r-vault"), totals.inVault, money);
  countUp(root.querySelector("#r-idle"), totals.idle, money);
  countUp(root.querySelector("#r-earned"), totals.earned, money);
  countUp(root.querySelector("#r-principal"), totals.principal, money);

  let sort = { key: "total", dir: -1 };
  const table = root.querySelector("#reserve-table");
  const draw = () => {
    const sorted = [...rows].sort((a, b) => {
      const av = a[sort.key] ?? -1;
      const bv = b[sort.key] ?? -1;
      return (typeof av === "string" ? av.localeCompare(bv) : av - bv) * sort.dir;
    });
    if (!sorted.length) {
      table.innerHTML = emptyState("No reserves yet", "A reserve appears here once its owner saves through StaqHub.");
      return;
    }
    table.innerHTML = `<div class="table-wrap"><table class="reserves"><thead><tr>${COLUMNS.map((c) =>
      c.sortable === false
        ? `<th>${esc(c.label)}</th>`
        : `<th class="${c.num ? "num" : ""}" aria-sort="${sort.key === c.key ? (sort.dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" class="sort" data-key="${c.key}">${esc(c.label)}<span aria-hidden="true">${sort.key === c.key ? (sort.dir > 0 ? "↑" : "↓") : ""}</span></button></th>`,
    ).join("")}</tr></thead><tbody>${sorted
      .map((r, i) => `<tr class="row-in" style="--i:${i}"><td>${walletLink(r.owner)}</td><td>${r.createdAt ? esc(dayLabel(r.createdAt)) : "–"}</td><td>${addressLink(r.reserve)}</td><td><div class="seg-bar thin" data-row="${i}"></div></td><td class="num">${money(r.idle)}</td><td class="num">${money(r.inVault)}</td><td class="num">${r.stocks ? r.stocks.toFixed(4) : "0"}</td><td class="num">${r.earned == null ? "–" : money(r.earned)}</td><td class="num"><b>${money(r.total)}</b></td></tr>`)
      .join("")}<tr class="total"><td>Total</td><td></td><td>${count(rows.length)} reserves</td><td></td><td class="num">${money(totals.idle)}</td><td class="num">${money(totals.inVault)}</td><td class="num">${stocks.shares ? stocks.shares.toFixed(4) : "0"}</td><td class="num">${money(totals.earned)}</td><td class="num">${money(totals.held)}</td></tr></tbody></table></div>`;
    table.querySelectorAll(".seg-bar.thin").forEach((el) => {
      const r = sorted[Number(el.dataset.row)];
      segmentedBar(el, { label: "Split", format: money, parts: [{ label: "In Morpho", value: r.inVault, color: COLORS.first }, { label: "Idle", value: r.idle, color: COLORS.second }] });
    });
  };
  table.addEventListener("click", (event) => {
    const key = event.target.closest(".sort")?.dataset.key;
    if (!key) return;
    sort = { key, dir: sort.key === key ? -sort.dir : key === "owner" || key === "reserve" ? 1 : -1 };
    draw();
  });
  draw();
}
