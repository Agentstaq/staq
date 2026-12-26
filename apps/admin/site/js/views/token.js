import { ago, change24h, count, esc, money, tinyMoney } from "../format.js";
import { addressLink, emptyState, sourceNote } from "../ui.js";

export const meta = { title: "Token", sub: "$STAQ on Base, from DexScreener", usesRange: false };

const TOKEN = "0x64c68a01F873ddc08E2E3633a849edEaDE9f8bA3";

export function render(root, ctx) {
  const entry = ctx.products?.token;
  const t = entry?.data;
  if (!t) {
    root.innerHTML = `<section class="card rise">${emptyState(ctx.products ? "DexScreener didn't answer" : "Reading the market", ctx.products ? `${esc(entry?.error || "")}. The next refresh asks again.` : "This takes a few seconds the first time.")}</section>`;
    return;
  }
  const tile = (i, label, value, sub, star = "") => `<div class="tile rise ${star}" style="--i:${i}"><div class="tile-label">${esc(label)}</div><div class="tile-value">${value}</div><div class="tile-foot"><div class="tile-sub">${esc(sub)}</div></div></div>`;
  root.innerHTML = `
  <div class="tiles">
    ${tile(0, "Price", tinyMoney(t.priceUsd), change24h(t.change24hPct), "star")}
    ${tile(1, "Market cap", money(t.marketCapUsd), "all tokens at this price")}
    ${tile(2, "Liquidity", money(t.liquidityUsd), `${count(t.pools)} pool${t.pools === 1 ? "" : "s"}`)}
    ${tile(3, "Traded in 24h", money(t.volume24hUsd), "every pool together")}
    ${tile(4, "Buys and sells, 24h", `${count(t.buys24h)} / ${count(t.sells24h)}`, "as DexScreener counts them")}
  </div>
  <section class="card rise" style="--i:5">
    <header class="card-head"><div><h3>The token</h3><p class="card-sub">Saving works without holding it</p></div><a class="text-link" href="${esc(/^https:\/\/dexscreener\.com\//.test(t.url) ? t.url : "https://dexscreener.com")}" target="_blank" rel="noopener">DexScreener</a></header>
    <dl class="facts">
      <div><dt>Contract</dt><dd>${addressLink(TOKEN, { short: false })}</dd></div>
      <div><dt>Trading since</dt><dd>${t.launchedAt ? esc(ago(t.launchedAt)) : "–"}</dd></div>
      <div><dt>Source</dt><dd>${sourceNote(entry, "DexScreener")}</dd></div>
    </dl>
  </section>`;
}
