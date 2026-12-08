import { areaChart, countUp } from "../charts.js";
import { axisMoney, dayLabel, esc, money, pct } from "../format.js";
import { reserveTotals } from "../metrics.js";
import { COLORS, addressLink, bindTableToggles, chartCard, dataTable, emptyState, skeleton, tile } from "../ui.js";

export const meta = { title: "Yield", sub: "What reserves earn on Morpho", usesRange: true };

const history = (series, window) =>
  [...(series || [])]
    .filter((p) => p && typeof p.y === "number" && p.x >= window.start && p.x < window.end)
    .sort((a, b) => a.x - b.x);

export function render(root, ctx) {
  const { window } = ctx;
  const vault = ctx.status?.morpho?.body?.data?.vaultByAddress;
  if (!ctx.status) {
    root.innerHTML = `<div class="tiles">${[0, 1, 2, 3].map((i) => `<div class="tile rise" style="--i:${i}">${skeleton(2)}</div>`).join("")}</div><section class="card rise" style="--i:4">${skeleton(6)}</section>`;
    return;
  }
  if (!vault) {
    root.innerHTML = `<section class="card rise">${emptyState("Morpho didn't answer", `The vault's rates could not be read just now${ctx.status?.morpho?.error ? ` (${esc(ctx.status.morpho.error)})` : ""}. Refresh to try again.`)}</section>`;
    return;
  }
  const apyNow = vault.state?.netApy ?? vault.state?.apy ?? null;
  const apySeries = history(vault.historicalState?.netApy, window);
  const tvlSeries = history(vault.historicalState?.totalAssetsUsd, window);
  const values = apySeries.map((p) => p.y);
  const average = values.length ? values.reduce((s, v) => s + v, 0) / values.length : null;
  const totals = ctx.reserves ? reserveTotals(ctx.reserves.rows) : null;
  const yearly = totals && apyNow != null ? totals.inVault * apyNow : null;
  const feeBps = ctx.reserves?.fee?.bps;

  root.innerHTML = `
  <div class="tiles">
    ${tile({ id: "y-now", label: "Net APY now", sub: `${esc(vault.name || "Morpho vault")}`, star: true, i: 0 })}
    ${tile({ id: "y-avg", label: `Average, ${window.label.toLowerCase()}`, sub: values.length ? `range ${pct(Math.min(...values))} to ${pct(Math.max(...values))}` : "no history in range", i: 1 })}
    ${tile({ id: "y-year", label: "Earning per year at this rate", sub: totals ? `on ${money(totals.inVault)} in the vault` : "loading reserves…", i: 2 })}
    ${tile({ id: "y-fee", label: "STAQ's share per year", sub: feeBps == null ? "fee not read yet" : `${feeBps / 100}% of the yield`, i: 3 })}
  </div>

  ${chartCard({
    id: "c-apy",
    title: "Net APY",
    sub: `${esc(vault.name || "Vault")} after its own fee, daily`,
    i: 4,
    table: dataTable(
      [{ key: "day", label: "Day" }, { key: "apy", label: "Net APY", num: true }],
      [...apySeries].reverse().map((p) => ({ day: esc(dayLabel(p.x)), apy: pct(p.y) })),
    ),
  })}

  ${chartCard({
    id: "c-tvl",
    title: "Vault size",
    sub: "Total deposits in the vault, all depositors, in USD",
    i: 5,
    table: dataTable(
      [{ key: "day", label: "Day" }, { key: "usd", label: "Deposits", num: true }],
      [...tvlSeries].reverse().map((p) => ({ day: esc(dayLabel(p.x)), usd: money(p.y, { compact: true }) })),
    ),
    note: `Vault ${addressLink(ctx.status.morpho.vault, { short: false })}. Rates move with Morpho's markets and are not promised to savers.`,
  })}`;

  countUp(root.querySelector("#y-now"), apyNow ?? 0, (v) => pct(v));
  countUp(root.querySelector("#y-avg"), average ?? 0, (v) => pct(v));
  countUp(root.querySelector("#y-year"), yearly ?? 0, money);
  countUp(root.querySelector("#y-fee"), yearly != null && feeBps != null ? (yearly * feeBps) / 10000 : 0, money);

  const apyEl = root.querySelector("#c-apy");
  if (apySeries.length) {
    areaChart(
      apyEl,
      {
        label: "Net APY over time",
        format: (v) => pct(v),
        axisFormat: (v) => pct(v, 1),
        series: [{ key: "apy", label: "Net APY", color: COLORS.first }],
        points: apySeries.map((p) => ({ label: dayLabel(p.x), values: { apy: p.y } })),
      },
      ctx.animate,
    );
  } else apyEl.innerHTML = emptyState("No rate history in this range", "Pick a longer range above.");

  const tvlEl = root.querySelector("#c-tvl");
  if (tvlSeries.length) {
    areaChart(
      tvlEl,
      {
        label: "Vault deposits over time",
        height: 220,
        format: (v) => money(v, { compact: true }),
        axisFormat: axisMoney,
        series: [{ key: "usd", label: "Deposits", color: COLORS.primary }],
        points: tvlSeries.map((p) => ({ label: dayLabel(p.x), values: { usd: p.y } })),
      },
      ctx.animate,
    );
  } else tvlEl.innerHTML = emptyState("No size history in this range", "Pick a longer range above.");
  bindTableToggles(root);
}
