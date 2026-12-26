import { hideTip } from "./charts.js";
import { ago, esc, money, shortAddress, when } from "./format.js";
import { buildHealth } from "./health.js";
import { RANGES, rangeWindow, readSaves } from "./metrics.js";
import { attachSpotlight, enterChrome, movePill, toast } from "./motion.js";
import { icon, skeleton } from "./ui.js";
import * as overview from "./views/overview.js";
import * as reserves from "./views/reserves.js";
import * as savings from "./views/savings.js";
import * as stocks from "./views/stocks.js";
import * as system from "./views/system.js";
import * as token from "./views/token.js";
import * as yieldView from "./views/yield.js";

const VIEWS = { overview, savings, reserves, yield: yieldView, stocks, token, system };
const NAV = ["overview", "savings", "reserves", "yield", "stocks", "token", "system"];
const SNAPSHOT_KEY = "staq-admin-snapshot-v5";
const LATENCY_KEY = "staq-admin-latency-v2";
const RANGE_KEY = "staq-admin-range";
const THEME_KEY = "staq-admin-theme";
const SNAPSHOT_VERSION = 5;
const REFRESH_MS = 60000;
const FOLLOW_UP_MS = [2000, 2000, 2000, 2000, 3000, 3000, 5000, 8000, 10000];

const $ = (selector) => document.querySelector(selector);
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  me: null,
  snapshot: null,
  saves: [],
  setups: [],
  followUps: 0,
  followUpTimer: null,
  range: localStorage.getItem(RANGE_KEY) || "30d",
  view: "overview",
  refreshing: false,
  error: null,
  rendered: new Set(),
};

function readJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function healthState() {
  const s = state.snapshot;
  return { status: s?.status ?? null, reserves: s?.reserves ?? null, head: s?.head ?? null, reading: s ? { behind: s.behind, complete: s.complete, readTo: s.chain?.readTo, error: s.scanError } : null, hub: s?.hub, products: s?.products ?? null, rpc: s?.rpc, rpcPreferred: s?.rpcPreferred, rpcIssues: s?.rpcIssues };
}

function context(animate) {
  const now = Math.floor(Date.now() / 1000);
  const logs = state.snapshot?.chain?.logs ?? [];
  const first = logs.reduce((min, log) => (log.ts && log.ts < min ? log.ts : min), Infinity);
  const status = state.snapshot?.status ?? null;
  const vault = status?.morpho?.body?.data?.vaultByAddress;
  return {
    me: state.me,
    saves: state.saves,
    reserves: state.snapshot?.reserves ?? null,
    reservesAt: state.snapshot?.reservesAt ?? null,
    reservesError: state.snapshot?.reservesError ?? null,
    setups: state.setups,
    created: logs.filter((log) => log.kind === "reserve"),
    stockArrivals: logs.filter((log) => log.kind === "stock"),
    direct: logs.filter((log) => log.kind === "direct"),
    autoSaves: logs.filter((log) => log.kind === "auto"),
    products: state.snapshot?.products ?? null,
    complete: !!state.snapshot?.complete,
    readTo: state.snapshot?.chain?.readTo?.ts ?? null,
    status,
    now,
    window: rangeWindow(state.range, now, Number.isFinite(first) ? first : null),
    health: buildHealth(healthState()),
    apy: vault ? (vault.state?.netApy ?? vault.state?.apy) : null,
    latency: readJson(LATENCY_KEY, []),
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
  movePill($(".nav"), document.querySelector(`[data-nav="${state.view}"]`));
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
  if (view.meta.usesRange) movePill($("#ranges"), document.querySelector(`#ranges [data-range="${state.range}"]`));
  const at = state.snapshot?.at;
  $("#live").className = `live${state.refreshing ? " busy" : ""}${state.error ? " failed" : ""}`;
  $("#live-text").textContent = state.error && !at ? "Couldn't load" : state.refreshing && !at ? "Loading…" : at ? `Updated ${ago(at)}` : "Loading…";
  renderReading();
  $("#refresh").disabled = state.refreshing;
}

function readingText() {
  const s = state.snapshot;
  if (!s || s.complete) return "";
  const upTo = s.chain?.readTo?.ts ? when(s.chain.readTo.ts) : "the last stored block";
  if (s.scanError && state.followUps >= FOLLOW_UP_MS.length) return `Saves are counted up to ${upTo}. Base's public RPCs aren't answering, so anything newer isn't in these numbers yet.`;
  return `Saves are counted up to ${upTo}. Checking the newest blocks now.`;
}

function renderReading() {
  const text = readingText();
  const bar = $("#reading");
  bar.hidden = !text;
  bar.textContent = text;
}

function loadingView() {
  const block = (i, lines) => `<section class="card rise" style="--i:${i}">${skeleton(lines)}</section>`;
  const notice = state.error ? `<section class="banner warn rise" role="status"><span class="pulse" aria-hidden="true"></span><div><b>Couldn't reach the dashboard</b><span>${esc(state.error)}. Trying again in a few seconds.</span></div></section>` : "";
  return `${notice}<div class="tiles">${[1, 2, 3, 4, 5].map((i) => `<div class="tile rise" style="--i:${i}">${skeleton(2)}</div>`).join("")}</div>${block(6, 7)}<div class="grid-2">${block(7, 5)}${block(8, 5)}</div>`;
}

function render({ animate = false, transition = false } = {}) {
  const view = VIEWS[state.view];
  const root = $("#view");
  const draw = () => {
    hideTip();
    const first = !state.rendered.has(state.view) && !!state.snapshot;
    if (state.snapshot) state.rendered.add(state.view);
    const motion = animate || first;
    const ctx = context(motion);
    renderChrome();
    renderNav(ctx.health);
    root.classList.toggle("animate-in", motion);
    if (!state.snapshot) {
      root.classList.add("animate-in");
      root.innerHTML = loadingView();
      return;
    }
    view.render(root, ctx);
  };
  if (transition && document.startViewTransition && !reducedMotion()) document.startViewTransition(draw);
  else draw();
}

function announceNewSaves(previous, next) {
  if (!previous) return;
  const seen = new Set(previous.map((s) => s.tx));
  const fresh = next.filter((s) => !seen.has(s.tx)).sort((a, b) => a.ts - b.ts).slice(-3);
  for (const save of fresh) toast(`New save · ${save.eth ? `${save.eth.toFixed(5)} ETH` : money(save.usd)}`, `${shortAddress(save.owner)} saved through StaqHub`);
}

function apply(snapshot, { announce = false } = {}) {
  const previous = state.snapshot ? state.saves : null;
  state.snapshot = snapshot;
  const { saves, setups } = readSaves(snapshot.chain?.logs);
  state.saves = saves;
  state.setups = setups;
  if (announce) announceNewSaves(previous, state.saves);
  const ms = snapshot.status?.api?.ms;
  if (typeof ms === "number") {
    const history = readJson(LATENCY_KEY, []);
    if (history.at(-1)?.at !== snapshot.at) writeJson(LATENCY_KEY, [...history, { at: snapshot.at, api: ms }].slice(-60));
  }
}

async function load({ fresh = false } = {}) {
  if (state.refreshing) return;
  state.refreshing = true;
  state.error = null;
  renderChrome();
  try {
    const response = await fetch(`/api/snapshot${fresh ? "?fresh=1" : ""}`, { cache: "no-store" });
    if (response.status === 401) {
      location.assign("/auth/signin?notice=expired");
      return;
    }
    if (!response.ok) {
      const reason = await response.json().then((body) => body?.error).catch(() => null);
      throw new Error(reason || `HTTP ${response.status}`);
    }
    const snapshot = await response.json();
    receive(snapshot, response.headers.get("X-Snapshot"));
  } catch (error) {
    state.error = String(error.message || error);
    if (!state.snapshot) {
      render();
      setTimeout(() => load(), 5000);
    }
  } finally {
    state.refreshing = false;
    renderChrome();
  }
}

function receive(snapshot, source) {
  state.error = null;
  const changed = snapshot.at !== state.snapshot?.at || snapshot.complete !== state.snapshot?.complete;
  const older = state.snapshot?.reserves && !snapshot.reserves;
  const hadData = !!state.snapshot;
  if (changed && !older) {
    apply(snapshot, { announce: hadData });
    if (snapshot.reserves) writeJson(SNAPSHOT_KEY, snapshot);
    if (hadData) flashChanged();
    render({ animate: !hadData });
  }
  followUp(source);
}

function followUp(source) {
  clearTimeout(state.followUpTimer);
  if (source === "fresh" || source === "built") {
    state.followUps = 0;
    return;
  }
  if (state.followUps >= FOLLOW_UP_MS.length) return;
  state.followUpTimer = setTimeout(() => load(), FOLLOW_UP_MS[state.followUps]);
  state.followUps += 1;
}

function flashChanged() {
  document.querySelector("#view")?.classList.add("updated");
  setTimeout(() => document.querySelector("#view")?.classList.remove("updated"), 1200);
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

function switchTheme() {
  const dark = document.documentElement.dataset.theme === "dark" || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
  const next = dark ? "light" : "dark";
  const swap = () => {
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
    render();
  };
  const button = $("#theme").getBoundingClientRect();
  document.documentElement.style.setProperty("--tx", `${button.left + button.width / 2}px`);
  document.documentElement.style.setProperty("--ty", `${button.top + button.height / 2}px`);
  if (document.startViewTransition && !reducedMotion()) {
    document.documentElement.classList.add("theme-swap");
    document.startViewTransition(swap).finished.finally(() => document.documentElement.classList.remove("theme-swap"));
  } else swap();
}

function boot() {
  for (const key of NAV) document.querySelector(`[data-nav="${key}"] .nav-icon`).innerHTML = icon(key, 19);
  $("#refresh").innerHTML = `${icon("refresh", 16)}<span>Refresh</span>`;
  $("#signout-btn").innerHTML = icon("out", 16);
  $("#ranges").innerHTML = `<span class="pill-bg" aria-hidden="true"></span>${RANGES.map((r) => `<button type="button" data-range="${r.key}" aria-pressed="false">${esc(r.label)}</button>`).join("")}`;
  applyTheme(localStorage.getItem(THEME_KEY));
  attachSpotlight(document);
  enterChrome();
  const placePills = () => {
    movePill($(".nav"), document.querySelector(`[data-nav="${state.view}"]`), false);
    movePill($("#ranges"), document.querySelector(`#ranges [data-range="${state.range}"]`), false);
  };
  document.fonts?.ready.then(placePills);
  new ResizeObserver(placePills).observe($("#ranges"));

  $("#ranges").addEventListener("click", (event) => {
    const key = event.target.closest("[data-range]")?.dataset.range;
    if (!key || key === state.range) return;
    state.range = key;
    localStorage.setItem(RANGE_KEY, key);
    render({ animate: true });
  });
  $("#refresh").addEventListener("click", () => load({ fresh: true }));
  $("#theme").addEventListener("click", switchTheme);
  window.addEventListener("hashchange", route);
  window.addEventListener("resize", placePills);
  document.addEventListener("keydown", (event) => {
    if (event.target.closest("input, textarea") || event.metaKey || event.ctrlKey || event.altKey) return;
    const index = Number(event.key) - 1;
    if (index >= 0 && index < NAV.length) location.hash = NAV[index];
    if (event.key === "r") load({ fresh: true });
  });
  setInterval(renderChrome, 15000);
  setInterval(() => {
    state.followUps = 0;
    if (!document.hidden) load();
  }, REFRESH_MS);
  document.addEventListener("visibilitychange", () => !document.hidden && state.snapshot && Date.now() / 1000 - state.snapshot.at > REFRESH_MS / 1000 && load());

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

  const cached = readJson(SNAPSHOT_KEY, null);
  if (cached?.v === SNAPSHOT_VERSION) apply(cached);
  route();
  load();
}

boot();
