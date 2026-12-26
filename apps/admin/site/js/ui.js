import { ago, esc, shortAddress } from "./format.js";
import { isTeam } from "./team.js";

export const SCAN = "https://basescan.org";

export const COLORS = {
  primary: "var(--series-0)",
  first: "var(--series-1)",
  second: "var(--series-2)",
};

const ICON_PATHS = {
  overview: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  savings: '<path d="M4 17l5-5 4 4 7-8"/><path d="M15 8h5v5"/>',
  reserves: '<path d="M3 9l9-5 9 5"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8"/><path d="M3 21h18"/>',
  yield: '<path d="M12 3v18"/><path d="M17 7.5c0-1.9-2.2-3.5-5-3.5s-5 1.6-5 3.5S9.2 11 12 11.5s5 1.6 5 3.5-2.2 3.5-5 3.5-5-1.6-5-3.5"/>',
  system: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  stocks: '<rect x="4" y="13" width="4" height="7" rx="1"/><rect x="10" y="8" width="4" height="12" rx="1"/><rect x="16" y="4" width="4" height="16" rx="1"/>',
  token: '<circle cx="12" cy="12" r="9"/><path d="M15 9.2c-.5-1-1.6-1.6-3-1.6-1.7 0-3 .9-3 2.2 0 3 6 1.4 6 4.4 0 1.3-1.3 2.2-3 2.2-1.4 0-2.6-.6-3.1-1.7"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M10 4v16"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  out: '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4"/><path d="M10 16l-4-4 4-4M6 12h10"/>',
  ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  warn: '<path d="M12 8v5M12 17h.01"/><path d="M10.3 3.9L2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
  bad: '<circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6M9 9l6 6"/>',
  off: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
};

export const icon = (name, size = 18) =>
  `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ""}</svg>`;

export const addressLink = (a, { short = true } = {}) =>
  a ? `<a class="mono addr" href="${SCAN}/address/${esc(a)}" target="_blank" rel="noopener" title="${esc(a)}">${esc(short ? shortAddress(a) : a)}</a>` : "–";

export const walletLink = (a) => `${addressLink(a)}${isTeam(a) ? ' <span class="team-tag">Team</span>' : ""}`;

export const sourceNote = (entry, name) => (entry?.error ? `${esc(name)} didn't answer${entry.at ? `. Showing its answer from ${esc(ago(entry.at))}` : ""}` : entry?.at ? `${esc(name)}, ${esc(ago(entry.at))}` : `Asking ${esc(name)}…`);

export const txLink = (h) => (h ? `<a class="mono addr" href="${SCAN}/tx/${esc(h)}" target="_blank" rel="noopener" title="${esc(h)}">${esc(h.slice(0, 8))}…${esc(h.slice(-4))}</a>` : "");

const STATUS_LABEL = { ok: "Healthy", warn: "Warning", bad: "Down", off: "Not set" };

export function statusPill(kind, text = STATUS_LABEL[kind]) {
  return `<span class="pill ${kind}">${icon(kind, 13)}<span>${esc(text)}</span></span>`;
}

export const SMALL_COUNT = 10;

export function countDelta(current, previous, change) {
  if (Math.min(current, previous) >= SMALL_COUNT) return delta(change);
  return `<span class="muted">${previous} in the previous period</span>`;
}

export function delta(change, { goodWhenUp = true, suffix = "vs previous period" } = {}) {
  if (change === null) return `<span class="delta new">New this period</span>`;
  if (change === undefined || Number.isNaN(change)) return "";
  if (Math.abs(change) < 0.005) return `<span class="delta flat">No change <span class="muted">${esc(suffix)}</span></span>`;
  const up = change > 0;
  const tone = up === goodWhenUp ? "good" : "bad";
  return `<span class="delta ${tone}"><b>${up ? "▲" : "▼"} ${Math.abs(change * 100).toFixed(Math.abs(change) < 0.1 ? 1 : 0)}%</b> <span class="muted">${esc(suffix)}</span></span>`;
}

export function tile({ id, label, sub = "", spark = "", star = false, i = 0 }) {
  return `<div class="tile rise${star ? " star" : ""}" style="--i:${i}"><div class="tile-label">${esc(label)}</div><div class="tile-value" id="${id}">–</div><div class="tile-foot"><div class="tile-sub">${sub}</div>${spark}</div></div>`;
}

export function legend(items, kind = "rect") {
  return `<div class="legend">${items.map((item) => `<span class="legend-item"><i class="key ${kind}" style="--c:${item.color}"></i>${esc(item.label)}</span>`).join("")}</div>`;
}

export function chartCard({ id, title, sub = "", legendHtml = "", table = "", i = 0, extraClass = "", note = "" }) {
  return `<section class="card chart-card rise ${extraClass}" style="--i:${i}">
    <header class="card-head"><div><h3>${esc(title)}</h3>${sub ? `<p class="card-sub">${sub}</p>` : ""}</div><div class="card-tools">${legendHtml}${table ? `<button class="icon-btn view-toggle" type="button" aria-pressed="false" title="Show as table" aria-label="Show ${esc(title)} as a table">${icon("table", 16)}</button>` : ""}</div></header>
    <div class="chart" id="${id}"></div>
    ${table ? `<div class="chart-table" hidden>${table}</div>` : ""}
    ${note ? `<p class="card-note">${note}</p>` : ""}
  </section>`;
}

export function dataTable(columns, rows) {
  if (!rows.length) return `<div class="empty">Nothing in this range yet.</div>`;
  return `<div class="table-wrap"><table><thead><tr>${columns.map((c) => `<th class="${c.num ? "num" : ""}">${esc(c.label)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((row) => `<tr>${columns.map((c) => `<td class="${c.num ? "num" : ""}">${row[c.key]}</td>`).join("")}</tr>`)
    .join("")}</tbody></table></div>`;
}

export function bindTableToggles(root) {
  for (const button of root.querySelectorAll(".view-toggle")) {
    button.addEventListener("click", () => {
      const card = button.closest(".card");
      const on = button.getAttribute("aria-pressed") !== "true";
      button.setAttribute("aria-pressed", String(on));
      button.innerHTML = icon(on ? "chart" : "table", 16);
      button.title = on ? "Show as chart" : "Show as table";
      card.querySelector(".chart").hidden = on;
      card.querySelector(".chart-table").hidden = !on;
    });
  }
}

export function emptyState(title, body) {
  return `<div class="empty-state"><div class="empty-art" aria-hidden="true"><i></i><i></i><i></i></div><h4>${esc(title)}</h4><p>${body}</p></div>`;
}

export function skeleton(lines = 3) {
  return `<div class="skeleton">${Array.from({ length: lines }, (_, i) => `<i style="width:${90 - i * 17}%"></i>`).join("")}</div>`;
}
