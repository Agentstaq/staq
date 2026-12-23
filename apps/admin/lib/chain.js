export const PUBLICNODE = "https://base-rpc.publicnode.com";
export const TENDERLY = "https://base.gateway.tenderly.co";
export const FALLBACK_RPCS = [PUBLICNODE, TENDERLY, "https://mainnet.base.org"];
const RPC_TIMEOUT_MS = 12000;
const TRIES_PER_PROVIDER = 2;
const THROTTLED_BATCH = 5;
const THROTTLED_PAUSE_MS = 250;
const LOG_PAUSE_MS = 900;
const MAX_ISSUES = 6;
const ENRICH_BATCH = 20;

export const HUB = "0xBAd52264820F196258728ddBd2B6eE9076042b5A";
export const AUTO_SAVE = "0x0d7f4e148bc37AC36a722A2E5B10585050141e93";
export const STOCK_INDEX = "0x4d96130C590aE8e40fFA863b5e10AD8e198a7342";
export const STAQ_TOKEN = "0x64c68a01F873ddc08E2E3633a849edEaDE9f8bA3";
export const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const HUB_DEPLOY_BLOCK = 51522161;
export const SETTLED_BLOCKS = 300;
export const BUILDER_SUFFIX = "62635f7a6e7134773934780b0080218021802180218021802180218021";

const TOPIC = {
  allocated: "0xc075145fcd4a1c667c24972b4d380e0a8a0a202539e4b0e01f72aa25f670ad25",
  reserveCreated: "0x739adf8b125e1cb869504dd0b6ac871e3b32b9e67a21a214aac5f1e5f7c2528e",
  autoSaved: "0x0ae4b73091ec839ef9645cd53e8dc67aa5244df4f6738101db35311fb42b1820",
  transfer: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
};
const SEL = {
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const lower = (a) => String(a).toLowerCase();
const hexNum = (h) => parseInt(h, 16);
const toHex = (n) => "0x" + n.toString(16);
const word = (hex, i = 0) => "0x" + hex.slice(2 + i * 64, 2 + (i + 1) * 64);
const asAddress = (w) => "0x" + w.slice(-40);
const padAddress = (a) => lower(a).replace(/^0x/, "").padStart(64, "0");
const padUint = (n) => BigInt(n).toString(16).padStart(64, "0");
const usdc = (raw) => Number(BigInt(raw)) / 1e6;
const eth = (raw) => Number(BigInt(raw)) / 1e18;

export class RpcError extends Error {}

export function rpcList(configured) {
  const own = String(configured || "")
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
  return [...new Set([...own, ...FALLBACK_RPCS])];
}

export function logSources(configured) {
  const own = rpcList(configured).filter((url) => !FALLBACK_RPCS.includes(url));
  return [
    ...own.map((url) => ({ url, span: 50000, batch: 5 })),
    { url: PUBLICNODE, span: 50000, batch: 5 },
    { url: TENDERLY, span: 10000, batch: 2, patience: 6 },
    { url: PUBLICNODE, span: 2000, batch: 10 },
  ];
}

export const hostOf = (url) => url.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

async function post(fetchImpl, url, requests, timeoutMs = RPC_TIMEOUT_MS) {
  try {
    const response = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(requests), signal: AbortSignal.timeout(timeoutMs) });
    const body = await response.json().catch(() => null);
    if (Array.isArray(body) && response.ok) return { body };
    const said = (Array.isArray(body) ? body.find((item) => item?.error) : body)?.error?.message;
    return { failure: `HTTP ${response.status}${said ? ` ${String(said).slice(0, 160)}` : ""}`, throttled: response.status === 429 };
  } catch (error) {
    return { failure: error.name === "TimeoutError" ? "timed out" : String(error.message || error) };
  }
}

export function createRpc(urls = FALLBACK_RPCS, fetchImpl = fetch, { pause = sleep } = {}) {
  const providers = Array.isArray(urls) ? urls : [urls];
  let id = 0;
  let current = 0;
  const issues = [];
  const note = (index, failure) => {
    const line = `${hostOf(providers[index])}: ${String(failure).slice(0, 200)}`;
    if (!issues.includes(line)) issues.push(line);
    if (issues.length > MAX_ISSUES) issues.shift();
  };
  async function inSmallBatches(url, requests) {
    const out = [];
    for (let start = 0; start < requests.length; start += THROTTLED_BATCH) {
      if (start) await pause(THROTTLED_PAUSE_MS);
      const { body } = await post(fetchImpl, url, requests.slice(start, start + THROTTLED_BATCH));
      if (!body) return null;
      out.push(...body);
    }
    return out;
  }
  async function fromProvider(index, requests) {
    let failure = "";
    for (let tryNumber = 0; tryNumber < TRIES_PER_PROVIDER; tryNumber++) {
      const result = await post(fetchImpl, providers[index], requests);
      if (result.body) return { body: result.body };
      failure = result.failure;
      if (result.throttled && requests.length > THROTTLED_BATCH && requests.length <= 4 * THROTTLED_BATCH) {
        const body = await inSmallBatches(providers[index], requests);
        if (body) return { body };
      }
      if (tryNumber < TRIES_PER_PROVIDER - 1) await pause((result.throttled ? 1000 : 300) + Math.random() * 200);
    }
    return { failure };
  }
  async function send(requests) {
    const failures = [];
    for (let step = 0; step < providers.length; step++) {
      const index = (current + step) % providers.length;
      const { body, failure } = await fromProvider(index, requests);
      if (body) {
        current = index;
        return body;
      }
      note(index, failure);
      failures.push(`${hostOf(providers[index])}: ${failure}`);
    }
    throw new RpcError(`Every Base RPC refused (${failures.join("; ")})`);
  }
  async function batch(calls) {
    if (!calls.length) return [];
    const requests = calls.map((call) => ({ jsonrpc: "2.0", id: ++id, method: call.method || "eth_call", params: call.params || [{ to: call.to, data: call.data }, "latest"] }));
    const byId = new Map((await send(requests)).map((item) => [item.id, item]));
    return requests.map((r) => byId.get(r.id) || { error: { message: "missing from batch" } });
  }
  async function values(calls) {
    const out = [];
    for (let start = 0; start < calls.length; start += 60) {
      for (const item of await batch(calls.slice(start, start + 60))) out.push(item.result && item.result !== "0x" ? item.result : null);
    }
    return out;
  }
  async function required(calls) {
    const out = await values(calls);
    const holes = out.flatMap((value, i) => (value === null ? [i] : []));
    if (holes.length) (await values(holes.map((i) => calls[i]))).forEach((value, k) => (out[holes[k]] = value));
    const missing = out.filter((value) => value === null).length;
    if (missing) throw new RpcError(`${hostOf(providers[current])} left ${missing} of ${calls.length} reads unanswered`);
    return out;
  }
  return { batch, values, required, host: () => hostOf(providers[current]), preferred: () => hostOf(providers[0]), issues: () => [...issues] };
}

export async function chainHead(rpc) {
  const [item] = await rpc.batch([{ method: "eth_getBlockByNumber", params: ["latest", false] }]);
  if (!item?.result) throw new RpcError("Base RPC did not return the latest block");
  return { number: hexNum(item.result.number), ts: hexNum(item.result.timestamp), seenAt: Math.floor(Date.now() / 1000) };
}

function decode(log) {
  const base = { block: hexNum(log.blockNumber), ts: log.blockTimestamp ? hexNum(log.blockTimestamp) : 0, tx: log.transactionHash, index: hexNum(log.logIndex) };
  const from = lower(log.address);
  const [topic] = log.topics;
  if (from === lower(HUB) && topic === TOPIC.allocated) return { ...base, kind: "save", owner: asAddress(log.topics[1]), token: lower(asAddress(log.topics[2])), amount: BigInt(word(log.data, 0)).toString() };
  if (from === lower(HUB) && topic === TOPIC.reserveCreated) return { ...base, kind: "reserve", owner: asAddress(log.topics[1]), reserve: asAddress(word(log.data, 0)) };
  if (from === lower(AUTO_SAVE) && topic === TOPIC.autoSaved) return { ...base, kind: "auto", owner: asAddress(log.topics[1]), reserve: asAddress(log.topics[2]), amount: BigInt(word(log.data, 0)).toString() };
  if (from === lower(STOCK_INDEX) && topic === TOPIC.transfer) return { ...base, kind: "stock", from: asAddress(log.topics[1]), reserve: asAddress(log.topics[2]), amount: BigInt(word(log.data, 0)).toString() };
  if (from === USDC && topic === TOPIC.transfer) return { ...base, kind: "direct", owner: asAddress(log.topics[1]), reserve: asAddress(log.topics[2]), amount: BigInt(word(log.data, 0)).toString() };
  return null;
}

const logKey = (log) => `${log.tx}:${log.index}`;
const inOrder = (a, b) => a.block - b.block || a.index - b.index;

function addLogs(chain, logs) {
  const seen = new Set(chain.logs.map(logKey));
  const fresh = logs.map(decode).filter((log) => log && !seen.has(logKey(log)));
  const all = [...chain.logs, ...fresh];
  const ownerOf = new Map(all.filter((log) => log.kind === "reserve").map((log) => [lower(log.reserve), lower(log.owner)]));
  const saved = new Set(all.filter((log) => log.kind === "save").map((log) => `${log.tx}:${lower(log.owner)}:${log.amount}`));
  const wanted = (log) => {
    if (log.kind === "stock") return ownerOf.has(lower(log.reserve));
    if (log.kind === "direct") return ownerOf.get(lower(log.reserve)) === lower(log.owner) && !saved.has(`${log.tx}:${lower(log.owner)}:${log.amount}`);
    return true;
  };
  chain.logs.push(...fresh.filter(wanted));
  chain.logs.sort(inOrder);
}

export function mergeHistory(a, b) {
  if (!a || !b) return a || b;
  const [older, newer] = a.next <= b.next ? [a, b] : [b, a];
  const byKey = new Map();
  for (const log of [...older.logs, ...newer.logs]) {
    const known = byKey.get(logKey(log));
    const coded = log.coded ?? known?.coded;
    byKey.set(logKey(log), { ...log, ts: log.ts || known?.ts || 0, ...(coded === undefined ? {} : { coded }) });
  }
  return { hub: newer.hub, next: newer.next, readTo: newer.readTo, logs: [...byKey.values()].sort(inOrder) };
}

const reservesIn = (chain) => chain.logs.filter((log) => log.kind === "reserve").map((log) => log.reserve);

function logRequests(ranges, reserves) {
  const ask = (id, filter) => ({ jsonrpc: "2.0", id, method: "eth_getLogs", params: [filter] });
  return ranges.flatMap(([from, to], i) => {
    const blocks = { fromBlock: toHex(from), toBlock: toHex(to) };
    const staq = ask(2 * i, { address: [HUB, AUTO_SAVE, STOCK_INDEX], ...blocks, topics: [Object.values(TOPIC)] });
    return reserves.length ? [staq, ask(2 * i + 1, { address: USDC, ...blocks, topics: [TOPIC.transfer, null, reserves.map((reserve) => "0x" + padAddress(reserve))] })] : [staq];
  });
}

export async function scanLogs(previous, target, { sources = logSources(), fetchImpl = fetch, pause = sleep, deadline = Infinity, maxRequests = Infinity } = {}) {
  const chain = structuredClone(previous);
  const issues = [];
  let at = 0;
  let strikes = 0;
  let requests = 0;
  while (chain.next <= target && at < sources.length && requests < maxRequests && Date.now() < deadline) {
    const { url, span, batch, patience = 3 } = sources[at];
    const ranges = [];
    for (let from = chain.next; from <= target && ranges.length < batch; from += span) ranges.push([from, Math.min(target, from + span - 1)]);
    requests += 1;
    const reserves = reservesIn(chain);
    const { body, failure } = await post(fetchImpl, url, logRequests(ranges, reserves));
    const byId = new Map((body || []).map((item) => [item.id, item]));
    const answers = ranges.map((_, i) => (reserves.length ? [byId.get(2 * i), byId.get(2 * i + 1)] : [byId.get(2 * i)]));
    const answered = (i) => answers[i].every((item) => Array.isArray(item?.result));
    let read = 0;
    let newReserve = false;
    while (read < ranges.length && answered(read)) {
      addLogs(chain, answers[read].flatMap((item) => item.result));
      newReserve = reservesIn(chain).length > reserves.length;
      if (newReserve) break;
      chain.next = ranges[read][1] + 1;
      read += 1;
    }
    if (newReserve || read === ranges.length) {
      strikes = 0;
      continue;
    }
    const line = `${hostOf(url)}: ${failure || answers[read].find((item) => item?.error)?.error.message || "no answer for a range"}`.slice(0, 220);
    if (!issues.includes(line)) issues.push(line);
    strikes = read ? 0 : strikes + 1;
    if (strikes >= patience) {
      at += 1;
      strikes = 0;
    } else await pause(LOG_PAUSE_MS * (strikes + 1));
  }
  return { chain, issues, requests };
}

export const archiveList = (configured) => [...new Set([...rpcList(configured).filter((url) => !FALLBACK_RPCS.includes(url)), TENDERLY, PUBLICNODE])];

async function inGroups(rpc, calls) {
  const answers = [];
  for (let start = 0; start < calls.length; start += ENRICH_BATCH) answers.push(...(await rpc.batch(calls.slice(start, start + ENRICH_BATCH))));
  return answers.map((item) => item?.result ?? null);
}

const blockCall = (block) => ({ method: "eth_getBlockByNumber", params: [toHex(block), false] });

export async function completeLogs(rpc, archive, previous) {
  const chain = structuredClone(previous);
  const untimed = [...new Set(chain.logs.filter((log) => !log.ts).map((log) => log.block))];
  const unread = [...new Set(chain.logs.filter((log) => log.kind === "save" && log.coded === undefined).map((log) => log.tx))];
  const answers = await inGroups(archive, [...untimed.map(blockCall), ...unread.map((tx) => ({ method: "eth_getTransactionByHash", params: [tx] }))]);
  const times = new Map(untimed.map((block, i) => [block, answers[i] ? hexNum(answers[i].timestamp) : 0]));
  const inputs = new Map(unread.map((tx, i) => [tx, answers[untimed.length + i]?.input]));
  for (const log of chain.logs) {
    if (!log.ts) log.ts = times.get(log.block) || 0;
    const input = inputs.get(log.tx);
    if (log.kind === "save" && log.coded === undefined && typeof input === "string") log.coded = lower(input).includes(BUILDER_SUFFIX);
  }
  const last = chain.next - 1;
  if (chain.readTo?.block !== last) {
    const [block] = await inGroups(rpc, [blockCall(last)]);
    if (block) chain.readTo = { block: last, ts: hexNum(block.timestamp) };
  }
  return chain;
}

export const unfinishedLogs = (chain) => chain.logs.filter((log) => !log.ts || (log.kind === "save" && log.coded === undefined)).length;

export async function loadReserves(rpc, logs) {
  const created = logs.filter((log) => log.kind === "reserve");
  if (!created.length) return { rows: [], vaults: [], operator: null, fee: null };
  const probe = created[0].reserve;
  const [registry, operator, feeConfig] = (await rpc.required([SEL.vaultRegistry, SEL.operator, SEL.feeConfig].map((data) => ({ to: probe, data })))).map(asAddress);
  const second = await rpc.batch([
    { to: registry, data: SEL.vaultCount },
    { to: feeConfig, data: SEL.feeBps },
    { to: feeConfig, data: SEL.feeRecipient },
    { method: "eth_getBalance", params: [operator, "latest"] },
  ]);
  const [vaultCount, bps, recipientWord, operatorBalance] = second.map((item) => (item?.result && item.result !== "0x" ? item.result : null));
  if (vaultCount === null) throw new RpcError("The vault registry did not answer");
  const recipient = recipientWord ? asAddress(recipientWord) : null;
  const vaults = (await rpc.required(Array.from({ length: hexNum(vaultCount) }, (_, i) => ({ to: registry, data: SEL.vaults + padUint(i) })))).map(asAddress);

  const balances = [];
  const principals = [];
  for (const { reserve } of created) {
    balances.push({ to: USDC, data: SEL.balanceOf + padAddress(reserve) }, { to: STOCK_INDEX, data: SEL.balanceOf + padAddress(reserve) });
    for (const vault of vaults) {
      balances.push({ to: vault, data: SEL.balanceOf + padAddress(reserve) });
      principals.push({ to: reserve, data: SEL.vaultPrincipal + padAddress(vault) });
    }
  }
  if (recipient) balances.push({ to: USDC, data: SEL.balanceOf + padAddress(recipient) });
  const held = await rpc.required(balances);
  const put = await rpc.values(principals);
  const stride = 2 + vaults.length;
  const shareCalls = [];
  const rows = created.map(({ owner, reserve, ts }, r) => {
    const row = { owner, reserve, createdAt: ts, idle: usdc(held[r * stride]), stocks: eth(held[r * stride + 1]), principal: 0, inVault: 0, hasPrincipal: false };
    vaults.forEach((vault, v) => {
      const shares = BigInt(held[r * stride + 2 + v]);
      const principal = put[r * vaults.length + v];
      row.principal += principal ? usdc(principal) : 0;
      row.hasPrincipal = row.hasPrincipal || principal !== null;
      if (shares > 0n) shareCalls.push({ row, vault, shares });
    });
    return row;
  });
  const assets = await rpc.required(shareCalls.map((s) => ({ to: s.vault, data: SEL.convertToAssets + padUint(s.shares) })));
  shareCalls.forEach((s, i) => (s.row.inVault += usdc(assets[i])));
  return {
    rows,
    vaults,
    operator: { address: operator, eth: operatorBalance ? eth(operatorBalance) : null },
    fee: { config: feeConfig, bps: bps ? hexNum(bps) : null, recipient, recipientUsdc: recipient ? usdc(held.at(-1)) : null },
  };
}
