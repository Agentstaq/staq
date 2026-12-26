import { areaChart, barChart, countUp, segmentedBar, sparkline } from "../charts.js";
import { ago, axisMoney, change24h, count, dayLabel, esc, money, pct, tinyMoney, when } from "../format.js";
import { automaticStockBuys, bucketize, change, cumulative, directTotals, periodStats, productTotals, reservesPerBucket, reserveTotals, stockSaves, unpricedText } from "../metrics.js";
import { COLORS, bindTableToggles, chartCard, dataTable, SMALL_COUNT, countDelta, delta, emptyState, legend, skeleton, statusPill, tile, walletLink } from "../ui.js";

export const meta = { title: "Overview", sub: "The whole product at a glance", usesRange: true, needsSaves: true };

const outside = (n, all) => (n === all ? "none are team wallets" : `${n} outside the team`);

function liveRows(ctx) {
  const { products } = ctx;
  const index = products?.index?.data;
  const market = products?.indexMarket?.data;
  const token = products?.token?.data;
  const auto = products?.autoSave?.data;
  const buying = automaticStockBuys(ctx.status?.stocks);
  const totals = productTotals(ctx);
  const held = ctx.reserves ? stockSaves({ rows: ctx.reserves.rows, arrivals: ctx.stockArrivals, navPerShare: index?.navPerShareUsd }) : null;
  const waiting = products ? "No answer" : "Reading…";
  return [
    { href: "#stocks", name: "$DOZEN index", detail: index ? `${tinyMoney(market?.priceUsd ?? index.navPerShareUsd)} a share · ${money(index.navUsd)} inside · ${change24h(market?.change24hPct ?? null)}` : waiting, kind: index ? "ok" : "off", short: index ? "Live" : "Unavailable" },
    { href: "#stocks", name: "Automatic stock buys", detail: unpricedText(buying) || buying.reason, kind: { on: "ok", paused: "warn", off: "off", unknown: "off" }[buying.state], short: { on: "On", paused: "Paused", off: "Off", unknown: "Unknown" }[buying.state] },
    { href: "#stocks", name: "Stocks in reserves", detail: held ? `${count(held.buys)} ${held.buys === 1 ? "arrival" : "arrivals"} so far${held.shares ? ` · ${held.shares.toFixed(4)} $DOZEN` : ""}` : "Reading reserves…", kind: held?.reserves ? "ok" : "off", short: held ? `${count(held.reserves)} hold it` : "…" },
    { href: "#token", name: "$STAQ token", detail: token ? `${money(token.marketCapUsd)} market cap · ${money(token.volume24hUsd)} traded in 24h` : waiting, kind: token ? "ok" : "off", short: token ? "Live" : "Unavailable" },
    { href: "#savings", name: "Base builder code", detail: `${count(totals.coded)} of ${count(totals.codeChecked)} saves carry it`, kind: totals.coded ? "ok" : "off", short: totals.coded ? "Tagging" : "None yet" },
    { href: "#system", name: "AutoSave contract", detail: `Deployed, not in use yet · ${count(ctx.autoSaves.length)} saves${auto ? ` · operator holds ${auto.operatorEth.toFixed(5)} ETH` : ""}`, kind: "off", short: ctx.autoSaves.length ? "Used" : "Not in use" },
  ];
}

export function render(root, ctx) {
  const { saves, window, reserves, health } = ctx;
  const buckets = bucketize(saves, window);
  const running = cumulative(saves, window);
  const { current, previous } = periodStats(saves, window);
  const totals = reserves ? reserveTotals(reserves.rows) : null;
  const apy = ctx.apy;
  const all = productTotals(ctx);
  const created = reservesPerBucket(ctx.created, window);
  const live = liveRows(ctx);
  const direct = directTotals(ctx.direct);
  const lastTx = [...saves].sort((a, b) => b.ts - a.ts)[0];
  const bucketWord = window.bucket > 86400 ? "week" : "day";
  const label = (b) => (window.bucket > 86400 ? `Week of ${dayLabel(b.start)}` : dayLabel(b.start));
  const sparkOf = (key) => sparkline(buckets.slice(-14).map((b) => b[key]));

  root.innerHTML = `
  <section class="hero rise" style="--i:0">
    <div class="hero-main">
      <div class="eyebrow">Held for savers right now</div>
      <div class="hero-value" id="hero-held">${totals ? "" : skeleton(1)}</div>
      <div class="hero-sub" id="hero-sub">${totals ? `${count(totals.funded)} of ${count(totals.count)} reserves funded · ${money(totals.inVault)} earning on Morpho${apy != null ? ` at ${pct(apy)}` : ""}${ctx.reservesError && ctx.reservesAt ? ` · as of ${when(ctx.reservesAt)}` : ""}` : "Reading every reserve from Base…"}</div>
    </div>
    <div class="hero-split">
      <div class="seg-bar tall" id="split"></div>
      ${legend([{ label: "Earning on Morpho", color: COLORS.first }, { label: "Idle in reserves", color: COLORS.second }])}
    </div>
  </section>

  <h2 class="group-title">Since launch <span>${ctx.complete ? "19 Sep 2026 to now" : `19 Sep 2026 to ${ctx.readTo ? esc(when(ctx.readTo)) : "now"}`}, setup dust left out</span></h2>
  <div class="tiles six">
    ${tile({ id: "a-reserves", label: "Reserves set up", sub: outside(all.reservesOutside, all.reserves), star: true, i: 1 })}
    ${tile({ id: "a-savers", label: "Wallets that saved", sub: outside(all.saversOutside, all.savers), i: 1 })}
    ${tile({ id: "a-saves", label: "Real saves", sub: outside(all.savesOutside, all.saves), i: 2 })}
    ${tile({ id: "a-usd", label: "Saved in USD", sub: `${money(all.usdOutside)} outside the team${all.eth ? ` · plus ${all.eth.toFixed(5)} ETH` : ""}`, i: 2 })}
    ${tile({ id: "a-active", label: "Active savers, 30 days", sub: `${count(all.active7)} in the last 7 days · ${count(all.active30Outside)} outside the team`, i: 3 })}
    <div class="tile rise" style="--i:3"><div class="tile-label">Last save</div><div class="tile-value">${all.last ? esc(ago(all.last)) : "–"}</div><div class="tile-foot"><div class="tile-sub">${lastTx ? `${esc(when(all.last))} · ${lastTx.eth ? `${lastTx.eth.toFixed(5)} ETH` : money(lastTx.usd)}` : "no saves yet"}</div></div></div>
  </div>

  ${direct.count ? `<p class="side-note">Not in these numbers: wallets also sent USDC straight to their own reserves ${count(direct.count)} times without StaqHub, ${money(direct.usd)} in total before withdrawals. The same money can be counted more than once, and it is not what reserves hold now. ${money(direct.usdOutside)} came from outside the team. The last one was on ${esc(when(direct.last))}.</p>` : ""}

  <h2 class="group-title">${window.key === "all" ? "All time" : `Last ${esc(window.label)}`}</h2>
  <div class="tiles">
    ${tile({ id: "t-saved", label: `Saved, ${window.label.toLowerCase()}`, sub: (Math.min(current.saves, previous.saves) >= SMALL_COUNT ? delta(change(current.usd, previous.usd)) : `<span class="muted">${money(previous.usd)} in the previous period</span>`), spark: sparkOf("usd"), star: true, i: 1 })}
    ${tile({ id: "t-saves", label: "Saves", sub: countDelta(current.saves, previous.saves, change(current.saves, previous.saves)), spark: sparkOf("saves"), i: 2 })}
    ${tile({ id: "t-savers", label: "Active savers", sub: countDelta(current.savers, previous.savers, change(current.savers, previous.savers)), spark: sparkOf("savers"), i: 3 })}
    ${tile({ id: "t-new", label: "New savers", sub: countDelta(current.newSavers, previous.newSavers, change(current.newSavers, previous.newSavers)), spark: sparkOf("newSavers"), i: 4 })}
    ${tile({ id: "t-earned", label: "Yield held now", sub: totals ? `on ${money(totals.principal)} in vaults now, withdrawn yield isn't counted` : "loading reserves…", i: 5 })}
  </div>

  <div class="grid-2">
    <section class="card rise" style="--i:6">
      <header class="card-head"><div><h3>What's live</h3><p class="card-sub">Everything shipped so far and its state right now</p></div></header>
      <div class="live-list">${live.map((row) => `<a class="live-row" href="${row.href}"><div><b>${esc(row.name)}</b><span>${esc(row.detail)}</span></div>${statusPill(row.kind, row.short)}</a>`).join("")}</div>
    </section>
    ${chartCard({
      id: "c-reserves",
      title: `New reserves per ${bucketWord}`,
      sub: `${count(created.reduce((sum, b) => sum + b.team + b.outside, 0))} set up in this range, ${count(all.reserves)} since launch`,
      i: 7,
      legendHtml: legend([{ label: "Outside the team", color: COLORS.first }, { label: "Team", color: COLORS.second }]),
      table: dataTable(
        [{ key: "when", label: "Period" }, { key: "o", label: "Outside the team", num: true }, { key: "t", label: "Team", num: true }],
        created.filter((b) => b.team + b.outside).map((b) => ({ when: esc(label(b)), o: count(b.outside), t: count(b.team) })).reverse(),
      ),
    })}
  </div>

  ${chartCard({
    id: "c-total",
    title: "Total saved",
    sub: `All-time USDC saved through StaqHub, by ${bucketWord}`,
    i: 6,
    table: dataTable(
      [{ key: "when", label: bucketWord === "week" ? "Week" : "Day" }, { key: "usd", label: "Total saved", num: true }],
      running.map((p) => ({ when: esc(label(p)), usd: money(p.usd) })).reverse(),
    ),
  })}

  <div class="grid-2">
    ${chartCard({
      id: "c-daily",
      title: `Saved per ${bucketWord}`,
      sub: `${money(current.usd)} across ${count(current.saves)} saves`,
      i: 7,
      table: dataTable(
        [{ key: "when", label: "Period" }, { key: "usd", label: "Saved", num: true }, { key: "n", label: "Saves", num: true }],
        buckets.filter((b) => b.saves).map((b) => ({ when: esc(label(b)), usd: money(b.usd), n: count(b.saves) })).reverse(),
      ),
    })}
    ${chartCard({
      id: "c-savers",
      title: `Savers per ${bucketWord}`,
      sub: "First save versus coming back",
      i: 8,
      legendHtml: legend([{ label: "New", color: COLORS.first }, { label: "Returning", color: COLORS.second }]),
      table: dataTable(
        [{ key: "when", label: "Period" }, { key: "n", label: "New", num: true }, { key: "r", label: "Returning", num: true }],
        buckets.filter((b) => b.savers).map((b) => ({ when: esc(label(b)), n: count(b.newSavers), r: count(b.returningSavers) })).reverse(),
      ),
    })}
  </div>

  <div class="grid-2">
    <section class="card rise" style="--i:9">
      <header class="card-head"><div><h3>Latest saves</h3><p class="card-sub">Newest first, straight from StaqHub</p></div><a class="text-link" href="#savings">All saves</a></header>
      <div class="feed" id="feed"></div>
    </section>
    <section class="card rise" style="--i:10">
      <header class="card-head"><div><h3>System</h3><p class="card-sub">${esc(health.summary)}</p></div><a class="text-link" href="#system">Details</a></header>
      <div class="mini-health">${health.items.map((item) => `<div class="mini-row"><span>${esc(item.title)}</span>${statusPill(item.kind, item.short)}</div>`).join("") || skeleton(4)}</div>
    </section>
  </div>`;

  if (totals) {
    countUp(root.querySelector("#hero-held"), totals.held, (v) => money(v));
    countUp(root.querySelector("#t-earned"), totals.earned, (v) => money(v));
    segmentedBar(root.querySelector("#split"), {
      label: "Where reserve money sits",
      format: money,
      parts: [
        { label: "Earning on Morpho", value: totals.inVault, color: COLORS.first },
        { label: "Idle in reserves", value: totals.idle, color: COLORS.second },
      ],
    });
  }
  countUp(root.querySelector("#a-reserves"), all.reserves, count);
  countUp(root.querySelector("#a-savers"), all.savers, count);
  countUp(root.querySelector("#a-saves"), all.saves, count);
  countUp(root.querySelector("#a-usd"), all.usd, money);
  countUp(root.querySelector("#a-active"), all.active30, count);
  countUp(root.querySelector("#t-saved"), current.usd, (v) => money(v));
  countUp(root.querySelector("#t-saves"), current.saves, count);
  countUp(root.querySelector("#t-savers"), current.savers, count);
  countUp(root.querySelector("#t-new"), current.newSavers, count);

  barChart(
    root.querySelector("#c-reserves"),
    {
      label: `New reserves per ${bucketWord}`,
      height: 370,
      format: count,
      axisFormat: count,
      integer: true,
      series: [
        { key: "outside", label: "Outside the team", color: COLORS.first },
        { key: "team", label: "Team", color: COLORS.second },
      ],
      bars: created.map((b) => ({ label: dayLabel(b.start), tip: label(b), values: b })),
    },
    ctx.animate,
  );
  areaChart(
    root.querySelector("#c-total"),
    {
      label: "Total USDC saved over time",
      format: money,
      axisFormat: axisMoney,
      series: [{ key: "usd", label: "Total saved", color: COLORS.primary }],
      points: running.map((p) => ({ label: dayLabel(p.start), tip: label(p), values: { usd: p.usd } })),
    },
    ctx.animate,
  );
  barChart(
    root.querySelector("#c-daily"),
    {
      label: `USDC saved per ${bucketWord}`,
      format: money,
      axisFormat: axisMoney,
      highlight: buckets.length - 1,
      series: [{ key: "usd", label: "", color: COLORS.primary }],
      bars: buckets.map((b) => ({ label: dayLabel(b.start), tip: label(b), values: { usd: b.usd }, extra: [`${count(b.saves)} saves`] })),
    },
    ctx.animate,
  );
  barChart(
    root.querySelector("#c-savers"),
    {
      label: `New and returning savers per ${bucketWord}`,
      format: count,
      axisFormat: count,
      integer: true,
      series: [
        { key: "newSavers", label: "New", color: COLORS.first },
        { key: "returningSavers", label: "Returning", color: COLORS.second },
      ],
      bars: buckets.map((b) => ({ label: dayLabel(b.start), tip: label(b), values: b })),
    },
    ctx.animate,
  );

  const latest = [...saves].sort((a, b) => b.ts - a.ts).slice(0, 7);
  root.querySelector("#feed").innerHTML = latest.length
    ? latest
        .map((s, i) => `<div class="feed-row rise" style="--i:${i}"><span class="feed-dot" aria-hidden="true"></span><div class="feed-who">${walletLink(s.owner)}<span class="muted">${esc(ago(s.ts))}</span></div><b class="feed-amt">${s.eth ? `${s.eth.toFixed(5)} ETH` : money(s.usd)}</b></div>`)
        .join("")
    : emptyState("No saves yet", "Saves appear here as soon as StaqHub records one.");
  bindTableToggles(root);
}
