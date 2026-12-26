import { ago, change24h, count, esc, money, tinyMoney } from "../format.js";
import { automaticStockBuys, stockSaves, unpricedText } from "../metrics.js";
import { COLORS, addressLink, emptyState, legend, sourceNote, statusPill, txLink, walletLink } from "../ui.js";

export const meta = { title: "Stocks", sub: "The Dozen ($DOZEN) and the stocks savers hold", usesRange: false };

const INDEX = "0x4d96130C590aE8e40fFA863b5e10AD8e198a7342";
const bps = (n) => (n == null ? "–" : `${(n / 100).toFixed(n % 100 ? 2 : 0)}%`);
const BUYING = { on: ["ok", "On"], paused: ["warn", "Paused"], off: ["off", "Off"], unknown: ["warn", "Unknown"] };

const tileOf = (i, label, value, sub, star = false) => `<div class="tile rise${star ? " star" : ""}" style="--i:${i}"><div class="tile-label">${esc(label)}</div><div class="tile-value">${value}</div><div class="tile-foot"><div class="tile-sub">${sub}</div></div></div>`;

function weights(stocks, unpriced, checked) {
  const widest = Math.max(1, ...stocks.map((s) => Math.max(s.weightBps || 0, s.targetBps || 0)));
  return stocks
    .map((s, i) => {
      const missing = unpriced.includes(s.symbol);
      return `<li class="weight rise" style="--i:${i}"><div class="weight-name"><b>${esc(s.symbol)}</b><span class="muted small">${esc(s.name || "")}</span></div><div class="weight-track" role="img" aria-label="${esc(`${s.symbol}: weight ${bps(s.weightBps)}, target ${bps(s.targetBps)}`)}"><i class="weight-fill" style="--w:${(((s.weightBps || 0) / widest) * 100).toFixed(2)}%;--c:${COLORS.first}"></i><i class="weight-target" style="--x:${(((s.targetBps || 0) / widest) * 100).toFixed(2)}%"></i></div><div class="weight-num"><b>${bps(s.weightBps)}</b><span class="muted small">${s.valueUsd == null ? "no value" : money(s.valueUsd)}</span></div><div class="weight-status">${statusPill(!checked ? "off" : missing ? "warn" : "ok", !checked ? "Not checked" : missing ? "No onchain price" : "Priced")}</div></li>`;
    })
    .join("");
}

export function render(root, ctx) {
  const { products, status } = ctx;
  const index = products?.index?.data;
  const market = products?.indexMarket?.data;
  const holders = products?.indexHolders?.data;
  const api = status?.stocks;
  const buying = automaticStockBuys(api);
  const [kind, short] = BUYING[buying.state];
  const other = api?.body?.index && api.body.index.toLowerCase() !== INDEX.toLowerCase();
  const held = ctx.reserves ? stockSaves({ rows: ctx.reserves.rows, arrivals: ctx.stockArrivals, navPerShare: index?.navPerShareUsd }) : null;
  const apiStocks = Array.isArray(api?.body?.stocks) ? api.body.stocks : [];
  const list = index?.stocks ?? apiStocks.map((s) => ({ symbol: s.symbol || s.token, name: "", weightBps: api.body.complete ? s.weightBps : null, targetBps: s.targetBps, valueUsd: s.valueUsdMicros ? Number(s.valueUsdMicros) / 1e6 : null }));
  const arrivals = [...ctx.stockArrivals].sort((a, b) => b.ts - a.ts).slice(0, 10);
  const savedWith = new Set(ctx.saves.map((save) => save.tx));

  root.innerHTML = `
  <section class="banner ${kind} rise" style="--i:0" role="status"><span class="pulse" aria-hidden="true"></span><div><b>Automatic stock buys: ${short.toLowerCase()}</b><span>${esc(unpricedText(buying))}${buying.unpriced.length && index?.marketOpen === false ? "Bankr says the US stock market is closed. " : ""}${esc(buying.reason)}${api?.missed ? ` Last answer from the STAQ API: ${esc(ago(api.readAt))}.` : ""}</span></div></section>
  ${other ? `<section class="banner warn rise" role="status"><span class="pulse" aria-hidden="true"></span><div><b>The API uses another index</b><span>It reports ${esc(api.body.index)}, and this page reads ${esc(INDEX)}.</span></div></section>` : ""}
  <div class="tiles six">
    ${tileOf(1, "Market price", market ? tinyMoney(market.priceUsd) : "–", market ? esc(change24h(market.change24hPct)) : sourceNote(products?.indexMarket, "GeckoTerminal"), true)}
    ${tileOf(2, "Value per share", index ? tinyMoney(index.navPerShareUsd) : "–", index ? `NAV by Bankr, ${esc(ago(index.navAsOf))}` : sourceNote(products?.index, "Bankr"))}
    ${tileOf(2, "Stocks inside", index ? money(index.navUsd) : "–", index?.supply != null ? `${index.supply.toFixed(2)} shares in circulation` : "")}
    ${tileOf(3, "Traded in 24h", market ? money(market.volume24hUsd) : "–", market ? `${count(market.buys24h)} buys, ${count(market.sells24h)} ${market.sells24h === 1 ? "sell" : "sells"}` : "")}
    ${tileOf(3, "Holders", holders ? count(holders.count) : "–", holders ? `GeckoTerminal's count, ${esc(ago(holders.asOf))}` : sourceNote(products?.indexHolders, "GeckoTerminal"))}
    ${tileOf(4, "Reserves holding it", held ? count(held.reserves) : "–", held ? (held.shares ? `${held.shares.toFixed(4)} $DOZEN${held.usd == null ? "" : `, ${money(held.usd)}`}` : "no $DOZEN has landed in one yet") : "Reading reserves…")}
  </div>

  <section class="card rise" style="--i:5">
    <header class="card-head"><div><h3>The ${count(list.length)} stocks</h3><p class="card-sub">Weight now against target. ${index ? "Weights and values from Bankr" : "From the STAQ API"}, onchain prices from the STAQ API</p></div>${legend([{ label: "Weight now", color: COLORS.first }, { label: "Target", color: "var(--ink)" }], "line")}</header>
    ${list.length ? `<ol class="weights">${weights(list, buying.unpriced, apiStocks.length > 0)}</ol>` : emptyState("Couldn't read the index", "Neither Bankr nor the STAQ API answered. The next refresh asks again.")}
  </section>

  <div class="grid-2">
    <section class="card rise" style="--i:6">
      <header class="card-head"><div><h3>Stock saves</h3><p class="card-sub">Every $DOZEN transfer into a saver's reserve, newest first</p></div></header>
      ${arrivals.length ? `<div class="table-wrap"><table><thead><tr><th>When</th><th>Reserve</th><th class="num">$DOZEN</th><th>Kind</th><th>Transaction</th></tr></thead><tbody>${arrivals.map((log) => `<tr><td>${esc(ago(log.ts))}</td><td>${walletLink(log.reserve)}</td><td class="num">${(Number(BigInt(log.amount)) / 1e18).toFixed(4)}</td><td>${savedWith.has(log.tx) ? "With a save" : "Stocks only"}</td><td>${txLink(log.tx)}</td></tr>`).join("")}</tbody></table></div>` : emptyState("No stock saves yet", "$DOZEN went live on 21 Dec 2026. The first buy that lands in a reserve shows here.")}
    </section>
    <section class="card rise" style="--i:7">
      <header class="card-head"><div><h3>The index</h3><p class="card-sub">Launched by STAQ through Bankr</p></div></header>
      <dl class="facts">
        <div><dt>Contract</dt><dd>${addressLink(INDEX, { short: false })}</dd></div>
        <div><dt>Live since</dt><dd>${index?.createdAt ? esc(ago(index.createdAt)) : "–"}</dd></div>
        <div><dt>Trade fee</dt><dd>${bps(index?.feeBps)}</dd></div>
        <div><dt>Bankr</dt><dd>${sourceNote(products?.index, "Bankr")}</dd></div>
        <div><dt>Market</dt><dd>${sourceNote(products?.indexMarket, "GeckoTerminal")}</dd></div>
      </dl>
    </section>
  </div>`;
}
