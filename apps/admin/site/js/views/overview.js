import { HUB_DEPLOY_BLOCK } from "../chain.js";
import { areaChart, barChart, countUp, segmentedBar, sparkline } from "../charts.js";
import { ago, axisMoney, count, dayLabel, esc, money, pct } from "../format.js";
import { bucketize, change, cumulative, periodStats, reserveTotals } from "../metrics.js";
import { COLORS, addressLink, bindTableToggles, chartCard, dataTable, delta, emptyState, legend, skeleton, statusPill, tile } from "../ui.js";

export const meta = { title: "Overview", sub: "Savings, reserves and health at a glance", usesRange: true, needsSaves: true };

const FALLBACK_BLOCK_SECONDS = 2;

function secondsPerBlock(head, times) {
  const earliest = Object.entries(times || {})
    .map(([block, ts]) => [Number(block), ts])
    .filter(([block, ts]) => block < head.number && ts < head.ts)
    .sort((a, b) => a[0] - b[0])[0];
  return earliest ? (head.ts - earliest[1]) / (head.number - earliest[0]) : FALLBACK_BLOCK_SECONDS;
}

function whyStillMissing(rpcRead) {
  if (!rpcRead) return "";
  if (rpcRead.preferred === "base-rpc.publicnode.com") return " No archive RPC reaches the server: BASE_RPC_URL isn't set on this deployment.";
  const reasons = [rpcRead.healError, ...(rpcRead.issues || [])].filter(Boolean);
  if (!reasons.length) return rpcRead.preferred && rpcRead.preferred !== "base-rpc.publicnode.com" ? ` Reading it again through ${rpcRead.preferred} on the next refresh.` : "";
  return ` Last try: ${reasons[0]}`;
}

function missingHistory({ gaps, head, times, rpcRead }) {
  if (!gaps?.length || !head) return "";
  const rate = secondsPerBlock(head, times);
  const dateOf = (block) => dayLabel(head.ts - (head.number - block) * rate);
  const windows = gaps.map(([from, to]) => (from === HUB_DEPLOY_BLOCK ? `from StaqHub's launch until about ${dateOf(to)}` : `from about ${dateOf(from)} to ${dateOf(to)}`)).join(", and ");
  return `<section class="banner warn rise" style="--i:0" role="status"><span class="pulse" aria-hidden="true"></span><div><b>Some history couldn't be read</b><span>The public Base RPC no longer serves blocks ${esc(windows)}, so saves made then aren't in these numbers.${esc(whyStillMissing(rpcRead))}</span></div></section>`;
}

export function render(root, ctx) {
  const { saves, window, reserves, health } = ctx;
  const buckets = bucketize(saves, window);
  const running = cumulative(saves, window);
  const { current, previous } = periodStats(saves, window);
  const totals = reserves ? reserveTotals(reserves.rows) : null;
  const apy = ctx.apy;
  const bucketWord = window.bucket > 86400 ? "week" : "day";
  const label = (b) => (window.bucket > 86400 ? `Week of ${dayLabel(b.start)}` : dayLabel(b.start));
  const sparkOf = (key) => sparkline(buckets.slice(-14).map((b) => b[key]));

  root.innerHTML = `
  ${missingHistory(ctx)}
  <section class="hero rise" style="--i:0">
    <div class="hero-main">
      <div class="eyebrow">Held for savers right now</div>
      <div class="hero-value" id="hero-held">${totals ? "" : skeleton(1)}</div>
      <div class="hero-sub" id="hero-sub">${totals ? `${count(totals.funded)} of ${count(totals.count)} reserves funded · ${money(totals.inVault)} earning on Morpho${apy != null ? ` at ${pct(apy)}` : ""}` : "Reading every reserve from Base…"}</div>
    </div>
    <div class="hero-split">
      <div class="seg-bar tall" id="split"></div>
      ${legend([{ label: "Earning on Morpho", color: COLORS.first }, { label: "Idle in reserves", color: COLORS.second }])}
    </div>
  </section>

  <div class="tiles">
    ${tile({ id: "t-saved", label: `Saved, ${window.label.toLowerCase()}`, sub: delta(change(current.usd, previous.usd)), spark: sparkOf("usd"), star: true, i: 1 })}
    ${tile({ id: "t-saves", label: "Saves", sub: delta(change(current.saves, previous.saves)), spark: sparkOf("saves"), i: 2 })}
    ${tile({ id: "t-savers", label: "Active savers", sub: delta(change(current.savers, previous.savers)), spark: sparkOf("savers"), i: 3 })}
    ${tile({ id: "t-new", label: "New savers", sub: delta(change(current.newSavers, previous.newSavers)), spark: sparkOf("newSavers"), i: 4 })}
    ${tile({ id: "t-earned", label: "Yield earned", sub: totals ? `on ${money(totals.principal)} principal` : "loading reserves…", i: 5 })}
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
  countUp(root.querySelector("#t-saved"), current.usd, (v) => money(v));
  countUp(root.querySelector("#t-saves"), current.saves, count);
  countUp(root.querySelector("#t-savers"), current.savers, count);
  countUp(root.querySelector("#t-new"), current.newSavers, count);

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
        .map((s, i) => `<div class="feed-row rise" style="--i:${i}"><span class="feed-dot" aria-hidden="true"></span><div class="feed-who">${addressLink(s.owner)}<span class="muted">${esc(ago(s.ts))}</span></div><b class="feed-amt">${s.eth ? `${s.eth.toFixed(5)} ETH` : money(s.usd)}</b></div>`)
        .join("")
    : emptyState("No saves yet", "Saves appear here as soon as StaqHub records one.");
  bindTableToggles(root);
}
