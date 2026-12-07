const RPC = "https://base-rpc.publicnode.com";
const HUB = "0xBAd52264820F196258728ddBd2B6eE9076042b5A";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const NATIVE = "0x0000000000000000000000000000000000000000";
const HUB_DEPLOY_BLOCK = 51522161;
const CHUNK = 50000;
const PARALLEL = 4;
const CACHE_KEY = "staq-admin-scan-v1";
const TOPIC_ALLOCATED = "0xc075145fcd4a1c667c24972b4d380e0a8a0a202539e4b0e01f72aa25f670ad25";
const TOPIC_RESERVE_CREATED = "0x739adf8b125e1cb869504dd0b6ac871e3b32b9e67a21a214aac5f1e5f7c2528e";
const SEL = {
  reserveOf: "0x9fa77b20",
  balanceOf: "0x70a08231",
  convertToAssets: "0x07a2d13a",
  vaultRegistry: "0xcdd7b38a",
  vaultCount: "0xa7c6a100",
  vaults: "0x8c64ea4a",
  operator: "0x570ca735",
  feeConfig: "0x1e5eb1d0",
  feeBps: "0x24a9d853",
  feeRecipient: "0x46904840",
  vaultPrincipal: "0x8db19a41",
};
const SCAN = "https://basescan.org";
const DAY = 86400;

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lower = (a) => String(a).toLowerCase();
const hexNum = (h) => parseInt(h, 16);
const word = (hex, i = 0) => "0x" + hex.slice(2 + i * 64, 2 + (i + 1) * 64);
const asAddress = (w) => "0x" + w.slice(-40);
const padAddress = (a) => lower(a).replace(/^0x/, "").padStart(64, "0");
const padUint = (n) => BigInt(n).toString(16).padStart(64, "0");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

let rpcId = 0;
async function rpc(method, params, tries = 4) {
  let last;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const response = await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
      const body = await response.json();
      if (body.error) {
        const message = body.error.message || JSON.stringify(body.error);
        if (/archive/i.test(message)) throw Object.assign(new Error(message), { archive: true });
        throw new Error(message);
      }
      return body.result;
    } catch (error) {
      if (error.archive) throw error;
      last = error;
      await sleep(400 * 2 ** attempt);
    }
  }
  throw last;
}

async function batchCall(calls) {
  const out = new Array(calls.length).fill(null);
  for (let start = 0; start < calls.length; start += 30) {
    const slice = calls.slice(start, start + 30);
    const payload = slice.map((call, i) => ({ jsonrpc: "2.0", id: start + i, method: call.method || "eth_call", params: call.params || [{ to: call.to, data: call.data }, "latest"] }));
    let results = null;
    for (let attempt = 0; attempt < 3 && !results; attempt++) {
      try {
        const response = await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
        const body = await response.json();
        if (Array.isArray(body)) results = body;
        else await sleep(500 * 2 ** attempt);
      } catch {
        await sleep(500 * 2 ** attempt);
      }
    }
    for (const item of results || []) {
      if (!item.error && item.result && item.result !== "0x") out[item.id] = item.result;
    }
  }
  return out;
}

function loadCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (cached && cached.hub === HUB) return cached;
  } catch {}
  return { hub: HUB, next: HUB_DEPLOY_BLOCK, logs: [], gaps: [], times: {} };
}

function saveCache(cache) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {}
}

function decode(log) {
  const base = { block: hexNum(log.blockNumber), tx: log.transactionHash, index: hexNum(log.logIndex) };
  if (log.topics[0] === TOPIC_ALLOCATED) {
    return { ...base, kind: "save", owner: asAddress(log.topics[1]), token: lower(asAddress(log.topics[2])), amount: BigInt(word(log.data, 0)).toString() };
  }
  return { ...base, kind: "reserve", owner: asAddress(log.topics[1]), reserve: asAddress(word(log.data, 0)) };
}

function addGap(cache, from, to) {
  const last = cache.gaps[cache.gaps.length - 1];
  if (last && last[1] + 1 >= from) last[1] = to;
  else cache.gaps.push([from, to]);
}

async function scan(cache, head, onProgress) {
  const total = Math.max(1, head - HUB_DEPLOY_BLOCK);
  while (cache.next <= head) {
    const ranges = [];
    for (let i = 0, from = cache.next; i < PARALLEL && from <= head; i++, from += CHUNK) ranges.push([from, Math.min(head, from + CHUNK - 1)]);
    const results = await Promise.all(
      ranges.map(async ([from, to]) => {
        try {
          const logs = await rpc("eth_getLogs", [{ address: HUB, fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16), topics: [[TOPIC_ALLOCATED, TOPIC_RESERVE_CREATED]] }]);
          return { from, to, logs };
        } catch (error) {
          return { from, to, error };
        }
      }),
    );
    for (const result of results) {
      if (result.error && !result.error.archive) {
        saveCache(cache);
        throw new Error(`Base RPC failed at block ${result.from}: ${result.error.message}`);
      }
      if (result.error) addGap(cache, result.from, result.to);
      else cache.logs.push(...result.logs.map(decode));
      cache.next = result.to + 1;
    }
    onProgress((cache.next - HUB_DEPLOY_BLOCK) / total);
  }
  const seen = new Set();
  cache.logs = cache.logs.filter((log) => {
    const key = `${log.tx}:${log.index}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  cache.logs.sort((a, b) => a.block - b.block || a.index - b.index);
  const missing = [...new Set(cache.logs.map((log) => log.block))].filter((block) => !cache.times[block]);
  const blocks = await batchCall(missing.map((block) => ({ method: "eth_getBlockByNumber", params: ["0x" + block.toString(16), false] })));
  missing.forEach((block, i) => {
    if (blocks[i]) cache.times[block] = hexNum(blocks[i].timestamp);
  });
  saveCache(cache);
}

const usdc = (amount) => Number(BigInt(amount)) / 1e6;
const eth = (amount) => Number(BigInt(amount)) / 1e18;

function money(n) {
  if (n === 0) return "$0";
  if (Math.abs(n) < 1) return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
const axisMoney = (n) => (n === 0 ? "$0" : n < 1 ? "$" + Number(n.toPrecision(2)) : "$" + Math.round(n).toLocaleString("en-US"));
const count = (n) => n.toLocaleString("en-US");
const when = (ts) => (ts ? new Date(ts * 1000).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "…");
function ago(ts) {
  if (!ts) return "";
  const s = Date.now() / 1000 - ts;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < DAY) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / DAY)}d ago`;
}
const addressLink = (a) => `<a class="mono" href="${SCAN}/address/${a}" target="_blank" rel="noopener">${a}</a>`;
const txLink = (h) => `<a class="mono" href="${SCAN}/tx/${h}" target="_blank" rel="noopener">${h.slice(0, 10)}…${h.slice(-6)}</a>`;
const pill = (kind, text) => `<span class="pill ${kind}">${esc(text)}</span>`;
const kpi = (label, value, sub = "", star = false) => `<div class="kpi${star ? " star" : ""}"><div class="label">${esc(label)}</div><div class="value">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`;

let state = { cache: null, days: 30, reserves: null, status: null, head: null };

function saves() {
  return state.cache.logs.filter((log) => log.kind === "save");
}

function renderActivity() {
  const all = saves();
  const times = state.cache.times;
  const now = Date.now() / 1000;
  const usdcSaves = all.filter((log) => log.token === USDC);
  const ethSaves = all.filter((log) => log.token === NATIVE);
  const totalUsdc = usdcSaves.reduce((sum, log) => sum + usdc(log.amount), 0);
  const totalEth = ethSaves.reduce((sum, log) => sum + eth(log.amount), 0);
  const owners = new Set(all.map((log) => lower(log.owner)));
  const within = (from, to) => all.filter((log) => times[log.block] && times[log.block] > now - from && times[log.block] <= now - to);
  const was = new Set(within(7 * DAY, 0).map((log) => lower(log.owner))).size;
  const wasBefore = new Set(within(14 * DAY, 7 * DAY).map((log) => lower(log.owner))).size;
  const day = within(DAY, 0);
  const reserves = state.cache.logs.filter((log) => log.kind === "reserve").length;
  const delta = was - wasBefore;
  $("kpis").innerHTML = [
    kpi("Weekly active savers", count(was), `${delta >= 0 ? "+" : ""}${delta} vs previous 7 days`, true),
    kpi("Total saved (USDC)", money(totalUsdc), totalEth ? `+ ${totalEth.toFixed(6)} ETH` : `${count(usdcSaves.length)} USDC saves`),
    kpi("Saves", count(all.length), `${count(day.length)} in the last 24h`),
    kpi("Unique savers", count(owners.size), "all time"),
    kpi("Reserves created", count(reserves), "ReserveCreated events"),
    kpi("Saved last 24h", money(day.filter((log) => log.token === USDC).reduce((sum, log) => sum + usdc(log.amount), 0))),
  ].join("");

  renderChart(usdcSaves);

  const byOwner = new Map();
  for (const log of usdcSaves) {
    const entry = byOwner.get(lower(log.owner)) || { owner: log.owner, total: 0, n: 0 };
    entry.total += usdc(log.amount);
    entry.n++;
    byOwner.set(lower(log.owner), entry);
  }
  const top = [...byOwner.values()].sort((a, b) => b.total - a.total).slice(0, 8);
  $("top").innerHTML = top.length
    ? top.map((entry) => `<div class="rank"><span class="who">${addressLink(entry.owner)}</span><span><b>${money(entry.total)}</b> <span class="muted">· ${entry.n}</span></span></div>`).join("")
    : `<div class="empty">No saves yet.</div>`;

  const latest = [...all].reverse().slice(0, 25);
  $("feed-note").textContent = `${count(all.length)} saves read from StaqHub`;
  $("feed").innerHTML = latest.length
    ? `<thead><tr><th>When</th><th>Wallet</th><th class="num">Amount</th><th>Tx</th></tr></thead><tbody>${latest
        .map((log) => {
          const amount = log.token === USDC ? money(usdc(log.amount)) : log.token === NATIVE ? `${eth(log.amount).toFixed(6)} ETH` : `${log.amount} (token ${log.token})`;
          return `<tr><td>${when(times[log.block])} <span class="muted">${ago(times[log.block])}</span></td><td>${addressLink(log.owner)}</td><td class="num">${amount}</td><td>${txLink(log.tx)}</td></tr>`;
        })
        .join("")}</tbody>`
    : `<tr><td class="empty">No saves yet.</td></tr>`;
}

function renderChart(usdcSaves) {
  const days = state.days;
  const today = Math.floor(Date.now() / 1000 / DAY);
  const buckets = Array.from({ length: days }, (_, i) => ({ day: today - days + 1 + i, total: 0, n: 0 }));
  for (const log of usdcSaves) {
    const ts = state.cache.times[log.block];
    if (!ts) continue;
    const bucket = buckets[Math.floor(ts / DAY) - (today - days + 1)];
    if (bucket) {
      bucket.total += usdc(log.amount);
      bucket.n++;
    }
  }
  const w = 760, h = 220, left = 64, bottom = 24, top = 10;
  const max = Math.max(...buckets.map((b) => b.total), 0.01);
  const step = (w - left) / days;
  const bars = buckets
    .map((b, i) => {
      const bh = (b.total / max) * (h - bottom - top);
      const label = new Date(b.day * DAY * 1000).toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
      return `<rect class="b${b.day === today ? " today" : ""}" x="${left + i * step + step * 0.15}" y="${h - bottom - bh}" width="${step * 0.7}" height="${Math.max(bh, b.total ? 1.5 : 0)}" rx="2" data-tip="${label}: ${money(b.total)} · ${b.n} saves"></rect>`;
    })
    .join("");
  const ticks = [0, 0.5, 1].map((f) => `<line class="grid" x1="${left}" x2="${w}" y1="${h - bottom - f * (h - bottom - top)}" y2="${h - bottom - f * (h - bottom - top)}"/><text class="axis" x="${left - 6}" y="${h - bottom - f * (h - bottom - top) + 4}" text-anchor="end">${axisMoney(max * f)}</text>`).join("");
  const labels = [0, Math.floor(days / 2), days - 1].map((i) => `<text class="axis" x="${left + i * step + step / 2}" y="${h - 6}" text-anchor="middle">${new Date(buckets[i].day * DAY * 1000).toLocaleDateString("en-GB", { day: "2-digit", month: "short" })}</text>`).join("");
  $("chart").innerHTML = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="USDC saved per day">${ticks}${bars}${labels}</svg>`;
}

async function loadReserves() {
  const logs = state.cache.logs;
  const owners = [...new Map(logs.map((log) => [lower(log.owner), log.owner])).values()];
  const known = new Map(logs.filter((log) => log.kind === "reserve").map((log) => [lower(log.owner), log.reserve]));
  const lookups = await batchCall(owners.map((owner) => ({ to: HUB, data: SEL.reserveOf + padAddress(owner) })));
  const reserves = owners.map((owner, i) => ({ owner, reserve: known.get(lower(owner)) || (lookups[i] ? asAddress(lookups[i]) : null) })).filter((r) => r.reserve);
  if (!reserves.length) return { rows: [], vaults: [], operator: null, fee: null };

  const probe = reserves[0].reserve;
  const [registry, operator, feeConfig] = await batchCall([
    { to: probe, data: SEL.vaultRegistry },
    { to: probe, data: SEL.operator },
    { to: probe, data: SEL.feeConfig },
  ]);
  let vaults = [];
  if (registry) {
    const [n] = await batchCall([{ to: asAddress(registry), data: SEL.vaultCount }]);
    const total = n ? hexNum(n) : 0;
    const list = await batchCall(Array.from({ length: total }, (_, i) => ({ to: asAddress(registry), data: SEL.vaults + padUint(i) })));
    vaults = list.filter(Boolean).map(asAddress);
  }

  const calls = [];
  for (const r of reserves) {
    calls.push({ to: USDC, data: SEL.balanceOf + padAddress(r.reserve) });
    for (const vault of vaults) {
      calls.push({ to: vault, data: SEL.balanceOf + padAddress(r.reserve) });
      calls.push({ to: r.reserve, data: SEL.vaultPrincipal + padAddress(vault) });
    }
  }
  const values = await batchCall(calls);
  let k = 0;
  const shareCalls = [];
  const rows = reserves.map((r) => {
    const row = { ...r, idle: values[k++] ? usdc(BigInt(values[k - 1])) : 0, shares: [], principal: 0 };
    for (const vault of vaults) {
      const shares = values[k++] ? BigInt(values[k - 1]) : 0n;
      const principal = values[k++];
      row.principal += principal ? usdc(BigInt(principal)) : 0;
      row.hasPrincipal = row.hasPrincipal || principal !== null;
      if (shares > 0n) {
        row.shares.push({ vault, shares });
        shareCalls.push({ row, vault, shares });
      }
    }
    row.inVault = 0;
    return row;
  });
  const assets = await batchCall(shareCalls.map((s) => ({ to: s.vault, data: SEL.convertToAssets + padUint(s.shares) })));
  shareCalls.forEach((s, i) => {
    if (assets[i]) s.row.inVault += usdc(BigInt(assets[i]));
  });

  let fee = null;
  if (feeConfig) {
    const [bps, recipient] = await batchCall([
      { to: asAddress(feeConfig), data: SEL.feeBps },
      { to: asAddress(feeConfig), data: SEL.feeRecipient },
    ]);
    fee = { config: asAddress(feeConfig), bps: bps ? hexNum(bps) : null, recipient: recipient ? asAddress(recipient) : null };
    if (fee.recipient) {
      const [balance] = await batchCall([{ to: USDC, data: SEL.balanceOf + padAddress(fee.recipient) }]);
      fee.recipientUsdc = balance ? usdc(BigInt(balance)) : 0;
    }
  }

  let operatorInfo = null;
  if (operator) {
    const address = asAddress(operator);
    const [balance] = await batchCall([{ method: "eth_getBalance", params: [address, "latest"] }]);
    operatorInfo = { address, eth: balance ? eth(BigInt(balance)) : null };
  }
  return { rows, vaults, operator: operatorInfo, fee };
}

function renderReserves() {
  const data = state.reserves;
  const status = state.status;
  const vaultState = status?.morpho?.body?.data?.vaultByAddress?.state;
  const apy = vaultState ? vaultState.netApy ?? vaultState.apy : null;
  if (!data) return;
  const rows = [...data.rows].sort((a, b) => b.idle + b.inVault - (a.idle + a.inVault));
  const idle = rows.reduce((s, r) => s + r.idle, 0);
  const inVault = rows.reduce((s, r) => s + r.inVault, 0);
  const principal = rows.reduce((s, r) => s + r.principal, 0);
  const earned = rows.filter((r) => r.hasPrincipal && r.inVault > 0).reduce((s, r) => s + Math.max(0, r.inVault - r.principal), 0);
  const funded = rows.filter((r) => r.idle + r.inVault > 0).length;
  $("yield-kpis").innerHTML = [
    kpi("Held in reserves", money(idle + inVault), `${funded} of ${rows.length} reserves funded`, true),
    kpi("Earning on Morpho", money(inVault), principal ? `principal ${money(principal)}` : ""),
    kpi("Idle USDC", money(idle), "not yet in a vault"),
    kpi("Yield earned (unclaimed)", money(earned), "vault value minus principal"),
    kpi("Morpho net APY", apy == null ? "—" : `${(apy * 100).toFixed(2)}%`, "live, varies"),
    kpi("STAQ fee on gains", data.fee?.bps == null ? "—" : `${data.fee.bps / 100}%`, data.fee?.recipientUsdc != null ? `recipient holds ${money(data.fee.recipientUsdc)}` : ""),
  ].join("");
  $("reserves-note").textContent = data.vaults.length ? `Vaults: ${data.vaults.join(", ")}` : "";
  $("reserves").innerHTML = rows.length
    ? `<thead><tr><th>Owner</th><th>Reserve</th><th class="num">Idle</th><th class="num">In vault</th><th class="num">Earned</th><th class="num">Total</th></tr></thead><tbody>${rows
        .map((r) => `<tr><td>${addressLink(r.owner)}</td><td>${addressLink(r.reserve)}</td><td class="num">${money(r.idle)}</td><td class="num">${money(r.inVault)}</td><td class="num">${r.hasPrincipal && r.inVault ? money(Math.max(0, r.inVault - r.principal)) : "—"}</td><td class="num"><b>${money(r.idle + r.inVault)}</b></td></tr>`)
        .join("")}<tr class="total"><td>Total</td><td>${count(rows.length)} reserves</td><td class="num">${money(idle)}</td><td class="num">${money(inVault)}</td><td class="num">${money(earned)}</td><td class="num">${money(idle + inVault)}</td></tr></tbody>`
    : `<tr><td class="empty">No reserves found.</td></tr>`;
}

function healthCard(title, kind, label, detail) {
  return `<div class="hc"><div class="row"><span class="title">${esc(title)}</span>${pill(kind, label)}</div><div class="detail">${detail}</div></div>`;
}

function renderHealth() {
  const s = state.status;
  const cards = [];
  if (s) {
    const api = s.api;
    const body = api.body || {};
    cards.push(
      healthCard(
        "Public API",
        api.ok && body.status === "ok" ? "ok" : "bad",
        api.ok ? (body.status === "ok" ? "Up" : "Degraded") : api.status ? `HTTP ${api.status}` : "Down",
        `api.agentstaq.xyz · ${api.ms} ms · served by ${api.servedBy === "railway" ? "Railway" : api.servedBy === "cloudflare" ? "Cloudflare tunnel (self-host)" : "unknown"}<br>Signing: ${body.signingAvailable ? "on" : "off"} · Pinned addresses: ${body.pinnedAddresses?.ok ? "ok" : esc(JSON.stringify(body.pinnedAddresses?.problems || "unknown"))}${api.error ? `<br>${esc(api.error)}` : ""}`,
      ),
    );
    if (s.railway) {
      const r = s.railway;
      cards.push(healthCard("Railway", r.ok && r.body?.status === "ok" ? "ok" : "bad", r.ok ? "Up" : r.status ? `HTTP ${r.status}` : "Down", `${r.ms} ms · Signing: ${r.body?.signingAvailable ? "on" : "off"}${r.error ? `<br>${esc(r.error)}` : ""}`));
    } else {
      cards.push(healthCard("Railway", "off", "Not set", "Set RAILWAY_HEALTH_URL to check Railway directly."));
    }
    const hubAddress = body.hubAddress || HUB;
    cards.push(healthCard("StaqHub", lower(hubAddress) === lower(HUB) ? "ok" : "warn", lower(hubAddress) === lower(HUB) ? "Matches" : "Changed", addressLink(hubAddress)));
  }
  const op = state.reserves?.operator;
  if (op) {
    const kind = op.eth == null ? "off" : op.eth < 0.00002 ? "bad" : op.eth < 0.0002 ? "warn" : "ok";
    cards.push(healthCard("Operator gas", kind, op.eth == null ? "Unknown" : `${op.eth.toFixed(6)} ETH`, addressLink(op.address)));
  }
  if (state.head) {
    const lag = Math.round(Date.now() / 1000 - state.head.ts);
    cards.push(healthCard("Base RPC", lag < 60 ? "ok" : "warn", lag < 60 ? "Live" : `${lag}s behind`, `Block ${count(state.head.number)} · ${esc(RPC.replace("https://", ""))}`));
  }
  $("health").innerHTML = cards.join("");

  const ci = s?.ci;
  if (!ci || !ci.configured) {
    $("ci").innerHTML = `<div class="empty">The repo is private, so CI needs a read-only GITHUB_TOKEN set on the admin site.</div>`;
  } else if (!ci.ok) {
    $("ci").innerHTML = `<div class="empty">GitHub said: ${esc(ci.error || `HTTP ${ci.status}`)}</div>`;
  } else {
    $("ci").innerHTML = ci.runs
      .map((run) => {
        const kind = run.status !== "completed" ? "warn" : run.conclusion === "success" ? "ok" : run.conclusion === "skipped" || run.conclusion === "cancelled" ? "off" : "bad";
        const label = run.status !== "completed" ? run.status : run.conclusion;
        return `<div class="run">${pill(kind, label)}<a class="t" href="${esc(run.url)}" target="_blank" rel="noopener">${esc(run.name)} · ${esc(run.title || "")}</a><span class="muted mono">${esc(run.sha)} · ${ago(Date.parse(run.at) / 1000)}</span></div>`;
      })
      .join("");
  }
}

function renderStocks() {
  const st = state.status?.stocks;
  if (!st) return;
  if (!st.ok) {
    $("stocks").innerHTML = `<div class="empty">Could not read /v1/stocks: ${esc(st.error || `HTTP ${st.status}`)}</div>`;
    return;
  }
  const index = st.body?.index;
  if (!index) {
    $("stocks").innerHTML = `<div class="big">Index not set yet</div><p class="muted">/v1/stocks returns no index, so every save goes to Morpho. Once STAQ_INDEX_ADDRESS is set on the API, the index and its holdings show here.</p>`;
    return;
  }
  const holdings = Array.isArray(index.holdings) ? index.holdings : Array.isArray(index.tokens) ? index.tokens : [];
  $("stocks").innerHTML = `<div class="big">Index live</div>${index.address ? `<p>${addressLink(index.address)}</p>` : ""}${
    holdings.length
      ? `<div class="table-wrap"><table><thead><tr><th>Token</th><th>Address</th><th class="num">Weight / amount</th></tr></thead><tbody>${holdings
          .map((h) => `<tr><td>${esc(h.symbol || h.label || "")}</td><td>${h.address ? addressLink(h.address) : ""}</td><td class="num">${esc(h.weight ?? h.amount ?? h.balance ?? "")}</td></tr>`)
          .join("")}</tbody></table></div>`
      : `<pre class="mono">${esc(JSON.stringify(index, null, 2))}</pre>`
  }`;
}

function renderFoot() {
  const gaps = state.cache.gaps;
  const firstRead = gaps.length && gaps[0][0] === HUB_DEPLOY_BLOCK ? gaps[0][1] + 1 : HUB_DEPLOY_BLOCK;
  const firstTs = state.cache.times[firstRead];
  const gapText = gaps.length
    ? `History is read from block ${count(firstRead)}${firstTs ? ` (${when(firstTs)})` : ""}. The free Base RPC does not serve blocks ${gaps.map(([a, b]) => `${count(a)}–${count(b)}`).join(", ")}, so saves in that window (StaqHub went live 19 Sep 2026) are not counted.`
    : "Full history since StaqHub went live (block 51,522,161, 19 Sep 2026).";
  $("foot").innerHTML = `Read-only. Every number comes from Base or STAQ's public API at load time; nothing here can move funds. ${gapText} Scans are cached in this browser; new blocks are read on each refresh.`;
}

function setUpdated(text) {
  $("updated").textContent = text;
}

async function refresh() {
  const button = $("refresh");
  button.disabled = true;
  setUpdated("Refreshing…");
  try {
    const statusPromise = fetch("/api/status", { credentials: "same-origin" })
      .then((r) => {
        if (r.status === 401) {
          location.reload();
          return null;
        }
        return r.json();
      })
      .catch(() => null);
    const headHex = await rpc("eth_blockNumber", []);
    const head = hexNum(headHex);
    const [block] = await batchCall([{ method: "eth_getBlockByNumber", params: [headHex, false] }]);
    state.head = { number: head, ts: block ? hexNum(block.timestamp) : Date.now() / 1000 };
    state.cache = loadCache();
    const fresh = state.cache.next < head - CHUNK;
    $("scan").hidden = !fresh;
    await scan(state.cache, head, (p) => {
      $("scan-bar").style.width = `${Math.min(100, p * 100).toFixed(1)}%`;
      $("scan-pct").textContent = `${Math.min(100, p * 100).toFixed(0)}%`;
    });
    $("scan").hidden = true;
    renderActivity();
    renderFoot();
    state.status = await statusPromise;
    renderHealth();
    renderStocks();
    state.reserves = await loadReserves();
    renderReserves();
    renderHealth();
    setUpdated(`Updated ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`);
  } catch (error) {
    $("scan-text").textContent = String(error.message || error);
    $("scan").hidden = false;
    setUpdated("Refresh failed");
  } finally {
    button.disabled = false;
  }
}

$("refresh").addEventListener("click", refresh);
$("range").addEventListener("click", (event) => {
  const days = Number(event.target.dataset.days);
  if (!days || !state.cache) return;
  state.days = days;
  for (const b of $("range").querySelectorAll("button")) b.classList.toggle("on", Number(b.dataset.days) === days);
  renderChart(saves().filter((log) => log.token === USDC));
});

const tip = document.createElement("div");
tip.className = "tip";
tip.hidden = true;
document.body.appendChild(tip);
document.addEventListener("mousemove", (event) => {
  const text = event.target?.dataset?.tip;
  if (!text) {
    tip.hidden = true;
    return;
  }
  tip.hidden = false;
  tip.textContent = text;
  tip.style.left = `${event.clientX + 12}px`;
  tip.style.top = `${event.clientY - 30}px`;
});

refresh();
setInterval(() => {
  if (!document.hidden && !$("refresh").disabled) refresh();
}, 120000);
