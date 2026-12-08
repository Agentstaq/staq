import { CHUNK, NATIVE, USDC, chainHead, eth, loadCache, loadReserves, lower, scan, usdc } from "./chain.js";
import { hideTip } from "./charts.js";
import { ago, esc } from "./format.js";
import { buildHealth } from "./health.js";
import { RANGES, rangeWindow } from "./metrics.js";
import { icon, skeleton } from "./ui.js";
import * as overview from "./views/overview.js";
import * as reserves from "./views/reserves.js";
import * as savings from "./views/savings.js";
import * as stocks from "./views/stocks.js";
import * as system from "./views/system.js";
import * as yieldView from "./views/yield.js";

const VIEWS = { overview, savings, reserves, yield: yieldView, system, stocks };
const NAV = ["overview", "savings", "reserves", "yield", "system", "stocks"];
const LATENCY_KEY = "staq-admin-latency-v1";
const RANGE_KEY = "staq-admin-range";
const THEME_KEY = "staq-admin-theme";
const REFRESH_MS = 120000;

const $ = (selector) => document.querySelector(selector);

const state = {
  me: null,
  cache: null,
  saves: [],
  head: null,
  reserves: null,
  status: null,
  range: localStorage.getItem(RANGE_KEY) || "30d",
  view: "overview",
  refreshing: false,
  updatedAt: null,
  error: null,
  rendered: new Set(),
};

function readLatency() {
  try {
    return JSON.parse(localStorage.getItem(LATENCY_KEY)) || [];
  } catch {
    return [];
  }
}

function recordLatency(sample) {
  const history = [...readLatency(), sample].slice(-60);
  try {
    localStorage.setItem(LATENCY_KEY, JSON.stringify(history));
  } catch {}
}

function normalize(cache) {
  return cache.logs
    .filter((log) => log.kind === "save")
    .map((log) => {
      const token = log.token === USDC ? "usdc" : log.token === NATIVE ? "eth" : log.token;
      return {
        owner: lower(log.owner),
        token,
        usd: token === "usdc" ? usdc(log.amount) : 0,
        eth: token === "eth" ? eth(log.amount) : 0,
        ts: cache.times[log.block] || 0,
        tx: log.tx,
        block: log.block,
      };
    });
}

function context(animate) {
  const now = Math.floor(Date.now() / 1000);
  const first = state.saves.reduce((min, s) => (s.ts && s.ts < min ? s.ts : min), Infinity);
  const health = buildHealth(state);
  const vault = state.status?.morpho?.body?.data?.vaultByAddress;
  return {
    ...state,
    now,
    window: rangeWindow(state.range, now, Number.isFinite(first) ? first : null),
    health,
    apy: vault ? (vault.state?.netApy ?? vault.state?.apy) : null,
    latency: readLatency(),
    animate,
  };
}

function renderNav(health) {
  for (const key of NAV) {
    const link = document.querySelector(`[data-nav="${key}"]`);
    link.classList.toggle("on", key === state.view);
    if (key === state.view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const badge = $('[data-nav="system"] .nav-badge');
  badge.className = `nav-badge ${health.worst}`;
  badge.hidden = health.worst === "ok" || health.worst === "off";
  badge.title = health.summary;
}

function renderChrome() {
  const view = VIEWS[state.view];
  $("#page-title").textContent = view.meta.title;
  $("#page-sub").textContent = view.meta.sub;
  $("#ranges").hidden = !view.meta.usesRange;
  for (const button of document.querySelectorAll("#ranges button")) {
    const on = button.dataset.range === state.range;
    button.classList.toggle("on", on);
    button.setAttribute("aria-pressed", String(on));
  }
  const live = $("#live");
  live.className = `live${state.refreshing ? " busy" : ""}${state.error ? " failed" : ""}`;
  $("#live-text").textContent = state.error ? "Refresh failed" : state.refreshing ? "Updating…" : state.updatedAt ? `Updated ${ago(state.updatedAt)}` : "Loading…";
  $("#refresh").disabled = state.refreshing;
}

function loadingView() {
  const block = (i, lines, extra = "") => `<section class="card rise ${extra}" style="--i:${i}">${skeleton(lines)}</section>`;
  return `<div class="tiles">${[0, 1, 2, 3, 4].map((i) => `<div class="tile rise" style="--i:${i}">${skeleton(2)}</div>`).join("")}</div>${block(5, 7)}<div class="grid-2">${block(6, 5)}${block(7, 5)}</div>`;
}

function render({ animate = false, transition = false } = {}) {
  const view = VIEWS[state.view];
  const root = $("#view");
  const draw = () => {
    hideTip();
    const first = !state.rendered.has(state.view);
    state.rendered.add(state.view);
    const ctx = context(animate || first);
    renderChrome();
    renderNav(ctx.health);
    root.classList.toggle("animate-in", animate || first);
    root.classList.remove("stale");
    if (view.meta.needsSaves && !state.cache) root.innerHTML = loadingView();
    else view.render(root, ctx);
  };
  if (transition && document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) document.startViewTransition(draw);
  else draw();
}

function setProgress(fraction, text) {
  const bar = $("#progress");
  if (fraction == null) {
    bar.classList.remove("on");
    return;
  }
  bar.classList.add("on");
  bar.style.setProperty("--p", `${Math.min(100, fraction * 100).toFixed(1)}%`);
  if (text) $("#progress-text").textContent = text;
}

async function fetchStatus() {
  const response = await fetch("/api/status", { credentials: "same-origin", cache: "no-store" });
  if (response.status === 401) {
    location.assign("/auth/signin?notice=expired");
    return null;
  }
  return response.json();
}

async function refresh() {
  if (state.refreshing) return;
  state.refreshing = true;
  state.error = null;
  $("#view").classList.add("stale");
  renderChrome();
  const statusPromise = fetchStatus().catch(() => null);
  try {
    const rpcStarted = performance.now();
    state.head = await chainHead();
    const rpcMs = Math.round(performance.now() - rpcStarted);
    state.cache = loadCache();
    const behind = state.cache.next < state.head.number - CHUNK;
    if (behind) setProgress(0, "Reading saves from Base…");
    await scan(state.cache, state.head.number, (p) => behind && setProgress(p, `Reading saves from Base · ${Math.round(p * 100)}%`));
    setProgress(null);
    state.saves = normalize(state.cache);
    render();
    state.status = await statusPromise;
    if (state.status) recordLatency({ at: Date.now(), api: state.status.api?.ms ?? null, rpc: rpcMs });
    render();
    state.reserves = await loadReserves(state.cache.logs);
    state.updatedAt = Math.floor(Date.now() / 1000);
  } catch (error) {
    state.error = String(error.message || error);
    setProgress(0, state.error);
    $("#progress").classList.add("failed");
  } finally {
    state.refreshing = false;
    render();
  }
}

function route() {
  const key = location.hash.replace("#", "");
  const next = VIEWS[key] ? key : "overview";
  const changed = next !== state.view;
  state.view = next;
  render({ transition: changed });
  if (changed) window.scrollTo({ top: 0, behavior: "instant" });
}

function applyTheme(theme) {
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  const dark = theme === "dark" || (!theme && matchMedia("(prefers-color-scheme: dark)").matches);
  $("#theme").innerHTML = icon(dark ? "sun" : "moon", 17);
  $("#theme").setAttribute("aria-label", dark ? "Use light theme" : "Use dark theme");
  $("#lockup").src = dark ? "/assets/staq-lockup-light.svg" : "/assets/staq-lockup-ink.svg";
}

async function boot() {
  for (const [key, el] of Object.entries({ overview: "overview", savings: "savings", reserves: "reserves", yield: "yield", system: "system", stocks: "stocks" })) {
    document.querySelector(`[data-nav="${key}"] .nav-icon`).innerHTML = icon(el, 19);
  }
  $("#refresh").innerHTML = `${icon("refresh", 16)}<span>Refresh</span>`;
  $("#signout-btn").innerHTML = icon("out", 16);
  $("#ranges").innerHTML = RANGES.map((r) => `<button type="button" data-range="${r.key}" aria-pressed="false">${esc(r.label)}</button>`).join("");
  applyTheme(localStorage.getItem(THEME_KEY));

  $("#ranges").addEventListener("click", (event) => {
    const key = event.target.closest("[data-range]")?.dataset.range;
    if (!key || key === state.range) return;
    state.range = key;
    localStorage.setItem(RANGE_KEY, key);
    render({ animate: true });
  });
  $("#refresh").addEventListener("click", refresh);
  $("#theme").addEventListener("click", () => {
    const dark = document.documentElement.dataset.theme === "dark" || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
    const next = dark ? "light" : "dark";
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
    render();
  });
  window.addEventListener("hashchange", route);
  document.addEventListener("keydown", (event) => {
    if (event.target.closest("input, textarea") || event.metaKey || event.ctrlKey || event.altKey) return;
    const index = Number(event.key) - 1;
    if (index >= 0 && index < NAV.length) location.hash = NAV[index];
    if (event.key === "r") refresh();
  });
  setInterval(() => renderChrome(), 30000);
  setInterval(() => !document.hidden && refresh(), REFRESH_MS);

  fetch("/api/me", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((me) => {
      state.me = me;
      if (!me) return;
      $("#me-email").textContent = me.email;
      $("#me-avatar").textContent = me.email.slice(0, 1).toUpperCase();
      if (state.view === "system") render();
    })
    .catch(() => {});

  route();
  refresh();
}

boot();
