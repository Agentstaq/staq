import { BLOCKS_PER_STEP, HUB_DEPLOY_BLOCK, chainHead, createRpc, scanLogs } from "./chain.js";
import { hideTip } from "./charts.js";
import { ago, esc, money, shortAddress } from "./format.js";
import { buildHealth } from "./health.js";
import { RANGES, rangeWindow } from "./metrics.js";
import { attachSpotlight, enterChrome, movePill, toast } from "./motion.js";
import { icon, skeleton } from "./ui.js";
import * as overview from "./views/overview.js";
import * as reserves from "./views/reserves.js";
import * as savings from "./views/savings.js";
import * as stocks from "./views/stocks.js";
import * as system from "./views/system.js";
import * as yieldView from "./views/yield.js";

const VIEWS = { overview, savings, reserves, yield: yieldView, system, stocks };
const NAV = ["overview", "savings", "reserves", "yield", "system", "stocks"];
const SNAPSHOT_KEY = "staq-admin-snapshot-v4";
const LATENCY_KEY = "staq-admin-latency-v2";
const RANGE_KEY = "staq-admin-range";
const THEME_KEY = "staq-admin-theme";
const REFRESH_MS = 60000;
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const NATIVE = "0x0000000000000000000000000000000000000000";

const $ = (selector) => document.querySelector(selector);
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  me: null,
  snapshot: null,
  building: null,
  backfilling: false,
  retriedStaleAt: null,
  saves: [],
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

function normalize(chain) {
  if (!chain) return [];
  return chain.logs
    .filter((log) => log.kind === "save")
    .map((log) => {
      const token = log.token === USDC ? "usdc" : log.token === NATIVE ? "eth" : log.token;
      return {
        owner: String(log.owner).toLowerCase(),
        token,
        usd: token === "usdc" ? Number(BigInt(log.amount)) / 1e6 : 0,
        eth: token === "eth" ? Number(BigInt(log.amount)) / 1e18 : 0,
        ts: chain.times[log.block] || 0,
        tx: log.tx,
        block: log.block,
      };
    });
}

function healthState() {
  const s = state.snapshot;
  return { status: s?.status ?? null, reserves: s?.reserves ?? null, head: s?.head ?? null, cache: s?.chain ?? null, hub: s?.hub, rpc: s?.rpc, rpcPreferred: s?.rpcPreferred, rpcIssues: s?.rpcIssues };
}

function context(animate) {
  const now = Math.floor(Date.now() / 1000);
  const first = state.saves.reduce((min, s) => (s.ts && s.ts < min ? s.ts : min), Infinity);
  const status = state.snapshot?.status ?? null;
  const vault = status?.morpho?.body?.data?.vaultByAddress;
  return {
    me: state.me,
    saves: state.saves,
    reserves: state.snapshot?.reserves ?? null,
    gaps: state.snapshot?.chain?.gaps ?? [],
    rpcRead: { used: state.snapshot?.rpc, preferred: state.snapshot?.rpcPreferred, issues: state.snapshot?.rpcIssues ?? [], healError: state.snapshot?.healError ?? null },
    head: state.snapshot?.head ?? null,
    times: state.snapshot?.chain?.times ?? {},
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
  $("#live-text").textContent = state.error && !at ? "Couldn't load" : state.refreshing && !at ? "Loading…" : at ? `Data from ${ago(at)}` : "Loading…";
  $("#refresh").disabled = state.refreshing;
}

function buildingText() {
  const building = state.building;
  if (state.backfilling) return { title: "Reading StaqHub's history from this browser", body: "The server's RPC is rate limited, so this browser reads the history once and saves it for every admin." };
  if (building?.buildError) return { title: "Base RPC isn't answering", body: `${building.buildError}. Trying again in a few seconds.` };
  if (state.error) return { title: "Couldn't reach the dashboard", body: `${state.error}. Trying again in a few seconds.` };
  return { title: "Reading StaqHub's history from Base", body: "Only the very first load does this. It's kept after, so the page opens instantly." };
}

function updateBuilding() {
  const card = document.querySelector(".first-load");
  if (!card) return render();
  const pct = Math.round((state.building?.progress ?? 0) * 100);
  const text = buildingText();
  card.classList.toggle("failed", !!(state.building?.buildError || state.error));
  card.querySelector("b").textContent = text.title;
  card.querySelector(".fl-text").textContent = text.body;
  card.querySelector(".fl-pct").textContent = `${pct}%`;
  card.querySelector(".fl-bar i").style.setProperty("--p", `${pct}%`);
}

function loadingView() {
  const block = (i, lines) => `<section class="card rise" style="--i:${i}">${skeleton(lines)}</section>`;
  const pct = Math.round((state.building?.progress ?? 0) * 100);
  const text = buildingText();
  return `<div class="first-load rise" style="--i:0"><span class="orbit" aria-hidden="true"><i></i><i></i><i></i></span><div class="fl-body"><div class="fl-head"><b>${esc(text.title)}</b><span class="fl-pct">${pct}%</span></div><span class="fl-text">${esc(text.body)}</span><div class="fl-bar" aria-hidden="true"><i style="--p:${pct}%"></i></div></div></div><div class="tiles">${[1, 2, 3, 4, 5].map((i) => `<div class="tile rise" style="--i:${i}">${skeleton(2)}</div>`).join("")}</div>${block(6, 7)}<div class="grid-2">${block(7, 5)}${block(8, 5)}</div>`;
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
  state.saves = normalize(snapshot.chain);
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
    if (response.status === 503 && !state.snapshot) {
      backfill(null);
      return;
    }
    if (!response.ok) {
      const reason = await response.json().then((body) => body?.error).catch(() => null);
      throw new Error(reason || `HTTP ${response.status}`);
    }
    const snapshot = await response.json();
    if (!snapshot.complete) {
      state.building = snapshot;
      if (!state.snapshot) updateBuilding();
      if (snapshot.buildError) backfill(snapshot);
      else setTimeout(() => load(), 0);
      return;
    }
    receive(snapshot, response.headers.get("X-Snapshot"));
  } catch (error) {
    state.error = String(error.message || error);
    if (!state.snapshot) {
      updateBuilding();
      setTimeout(() => load(), 10000);
    }
  } finally {
    state.refreshing = false;
    renderChrome();
  }
}

async function backfill(partial) {
  if (state.backfilling) return;
  state.backfilling = true;
  state.error = null;
  updateBuilding();
  try {
    const rpc = createRpc();
    const head = await chainHead(rpc);
    let chain = partial?.chain ?? null;
    while (!chain || chain.next <= head.number) {
      chain = await scanLogs(rpc, chain, head.number, { limit: BLOCKS_PER_STEP });
      state.building = { ...(state.building ?? {}), buildError: null, progress: Math.min(0.97, (chain.next - HUB_DEPLOY_BLOCK) / (head.number + 1 - HUB_DEPLOY_BLOCK)) };
      updateBuilding();
    }
    const response = await fetch("/api/snapshot", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(chain) });
    const snapshot = await response.json().catch(() => null);
    if (!response.ok || !snapshot) throw new Error(snapshot?.error || `HTTP ${response.status}`);
    state.backfilling = false;
    if (!snapshot.complete) {
      state.building = snapshot;
      setTimeout(() => load(), 0);
      return;
    }
    receive(snapshot, "built");
  } catch (error) {
    state.backfilling = false;
    state.error = String(error.message || error);
    updateBuilding();
    setTimeout(() => load(), 10000);
  }
}

function receive(snapshot, source) {
  state.building = null;
  state.error = null;
  const changed = snapshot.at !== state.snapshot?.at;
  const hadData = !!state.snapshot;
  apply(snapshot, { announce: hadData });
  writeJson(SNAPSHOT_KEY, snapshot);
  if (changed) {
    if (hadData) flashChanged();
    render({ animate: !hadData });
  }
  if (source === "stale" && state.retriedStaleAt !== snapshot.at) {
    state.retriedStaleAt = snapshot.at;
    setTimeout(() => load(), 7000);
  }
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
  setInterval(() => !document.hidden && load(), REFRESH_MS);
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
  if (cached?.v === 4 && cached.complete) apply(cached);
  route();
  load();
}

boot();
