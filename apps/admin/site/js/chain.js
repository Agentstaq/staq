export const RPC = "https://base-rpc.publicnode.com";
export const FALLBACK_RPCS = [RPC];
const RPC_TIMEOUT_MS = 20000;
const TRIES_PER_PROVIDER = 3;
const THROTTLED_BATCH = 5;
const THROTTLED_PAUSE_MS = 250;
const MAX_ISSUES = 6;
export const HUB = "0xBAd52264820F196258728ddBd2B6eE9076042b5A";
export const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const NATIVE = "0x0000000000000000000000000000000000000000";
export const HUB_DEPLOY_BLOCK = 51522161;
export const CHUNK = 50000;
export const RANGES_PER_BATCH = 40;
export const PARALLEL_BATCHES = 2;
export const BLOCKS_PER_STEP = CHUNK * RANGES_PER_BATCH * PARALLEL_BATCHES;
export const GAP_RETRY_SECONDS = 6 * 3600;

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
const isArchiveRefusal = (error) => /archive/i.test(error?.message || "");
const RETRY_BATCH = 5;
const RETRY_PASSES = 4;

export class RpcError extends Error {}

function refusesEveryLogQuery(requests, body) {
  if (!body.length || !requests.every((r) => r.method === "eth_getLogs")) return false;
  return body.every((item) => item.error && !isArchiveRefusal(item.error));
}

export function rpcList(configured) {
  const own = String(configured || "")
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
  return [...new Set([...own, ...FALLBACK_RPCS])];
}

const hostOf = (url) => url.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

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
  async function attempt(url, requests) {
    try {
      const response = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(requests), signal: AbortSignal.timeout(RPC_TIMEOUT_MS) });
      const body = await response.json().catch(() => null);
      if (Array.isArray(body) && refusesEveryLogQuery(requests, body)) return { failure: `refused every log query: ${body.find((item) => item.error)?.error?.message}`, final: true, refusedBody: body };
      if (Array.isArray(body)) return { body };
      if (response.status === 429) return { failure: `HTTP 429${body?.error?.message ? ` ${body.error.message}` : ""}`, throttled: true };
      if (body && body.error && isArchiveRefusal(body.error)) return { body: requests.map((r) => ({ id: r.id, error: body.error })) };
      return { failure: `HTTP ${response.status}${body?.error?.message ? ` ${body.error.message}` : ""}` };
    } catch (error) {
      return { failure: error.name === "TimeoutError" ? "timed out" : String(error.message || error) };
    }
  }
  async function inSmallBatches(url, requests) {
    const out = [];
    for (let start = 0; start < requests.length; start += THROTTLED_BATCH) {
      if (start) await pause(THROTTLED_PAUSE_MS);
      const { body } = await attempt(url, requests.slice(start, start + THROTTLED_BATCH));
      if (!body) return null;
      out.push(...body);
    }
    return out;
  }
  async function fromProvider(index, requests) {
    let failure = "";
    for (let tryNumber = 0; tryNumber < TRIES_PER_PROVIDER; tryNumber++) {
      const result = await attempt(providers[index], requests);
      if (result.body) return { body: result.body };
      failure = result.failure;
      if (result.final) return { failure, refusedBody: result.refusedBody };
      if (result.throttled && requests.length > THROTTLED_BATCH) {
        const body = await inSmallBatches(providers[index], requests);
        if (body) return { body };
      }
      if (tryNumber < TRIES_PER_PROVIDER - 1) await pause((result.throttled ? 1000 : 300) * 2 ** tryNumber + Math.random() * 200);
    }
    return { failure };
  }
  async function send(requests) {
    const failures = [];
    let refused = null;
    for (let step = 0; step < providers.length; step++) {
      const index = (current + step) % providers.length;
      const { body, failure, refusedBody } = await fromProvider(index, requests);
      if (body) {
        current = index;
        return body;
      }
      note(index, failure);
      failures.push(`${hostOf(providers[index])}: ${failure}`);
      refused = refusedBody ?? refused;
    }
    if (refused) return refused;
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
  return { batch, values, host: () => hostOf(providers[current]), preferred: () => hostOf(providers[0]), issues: () => [...issues] };
}

function decode(log) {
  const base = { block: hexNum(log.blockNumber), tx: log.transactionHash, index: hexNum(log.logIndex) };
  if (log.topics[0] === TOPIC_ALLOCATED) return { ...base, kind: "save", owner: asAddress(log.topics[1]), token: lower(asAddress(log.topics[2])), amount: BigInt(word(log.data, 0)).toString() };
  return { ...base, kind: "reserve", owner: asAddress(log.topics[1]), reserve: asAddress(word(log.data, 0)) };
}

function addGap(gaps, from, to) {
  const last = gaps[gaps.length - 1];
  if (last && last[1] + 1 >= from) last[1] = Math.max(last[1], to);
  else gaps.push([from, to]);
}

export function emptyChain() {
  return { hub: HUB, next: HUB_DEPLOY_BLOCK, logs: [], gaps: [], times: {} };
}

export async function chainHead(rpc) {
  const [item] = await rpc.batch([{ method: "eth_getBlockByNumber", params: ["latest", false] }]);
  if (!item?.result) throw new RpcError("Base RPC did not return the latest block");
  return { number: hexNum(item.result.number), ts: hexNum(item.result.timestamp), seenAt: Math.floor(Date.now() / 1000) };
}

async function readRanges(rpc, ranges) {
  const batches = [];
  for (let i = 0; i < ranges.length; i += RANGES_PER_BATCH) batches.push(ranges.slice(i, i + RANGES_PER_BATCH));
  const results = new Array(batches.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < batches.length) {
      const index = cursor++;
      let pending = batches[index];
      const done = [];
      let lastError = "";
      for (let pass = 0; pending.length && pass <= RETRY_PASSES; pass++) {
        if (pass) await sleep(400 * 2 ** pass);
        const size = pass ? RETRY_BATCH : pending.length;
        const retry = [];
        for (let start = 0; start < pending.length; start += size) {
          const group = pending.slice(start, start + size);
          const answers = await rpc.batch(group.map(([from, to]) => ({ method: "eth_getLogs", params: [{ address: HUB, fromBlock: toHex(from), toBlock: toHex(to), topics: [[TOPIC_ALLOCATED, TOPIC_RESERVE_CREATED]] }] })));
          answers.forEach((answer, i) => {
            if (Array.isArray(answer.result)) done.push({ range: group[i], logs: answer.result });
            else if (isArchiveRefusal(answer.error)) done.push({ range: group[i], gap: true });
            else {
              lastError = answer.error?.message || lastError;
              retry.push(group[i]);
            }
          });
        }
        pending = retry;
      }
      if (pending.length) throw new RpcError(`Base RPC kept failing from block ${pending[0][0]} (${pending.length} ranges): ${lastError || "no reason given"}`);
      results[index] = done;
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_BATCHES, batches.length) }, worker));
  return results.flat().sort((a, b) => a.range[0] - b.range[0]);
}

function splitRanges(from, to) {
  const ranges = [];
  for (let start = from; start <= to; start += CHUNK) ranges.push([start, Math.min(to, start + CHUNK - 1)]);
  return ranges;
}

function addLogs(chain, results) {
  const seen = new Set(chain.logs.map((log) => `${log.tx}:${log.index}`));
  for (const { logs } of results.filter((r) => !r.gap)) {
    for (const log of logs.map(decode)) {
      const key = `${log.tx}:${log.index}`;
      if (!seen.has(key)) {
        seen.add(key);
        chain.logs.push(log);
      }
    }
  }
  chain.logs.sort((a, b) => a.block - b.block || a.index - b.index);
}

async function fillTimes(rpc, chain) {
  const missing = [...new Set(chain.logs.map((log) => log.block))].filter((block) => !chain.times[block]);
  const blocks = await rpc.batch(missing.map((block) => ({ method: "eth_getBlockByNumber", params: [toHex(block), false] })));
  missing.forEach((block, i) => {
    if (blocks[i]?.result) chain.times[block] = hexNum(blocks[i].result.timestamp);
  });
}

export async function scanLogs(rpc, previous, head, { limit = Infinity } = {}) {
  const chain = previous && lower(previous.hub) === lower(HUB) ? structuredClone(previous) : emptyChain();
  const target = Math.min(head, chain.next + limit - 1);
  const results = await readRanges(rpc, splitRanges(chain.next, target));
  for (const { range, gap } of results) if (gap) addGap(chain.gaps, range[0], range[1]);
  chain.next = Math.max(chain.next, target + 1);
  addLogs(chain, results);
  await fillTimes(rpc, chain);
  return chain;
}

export async function healGaps(rpc, previous, { limit = BLOCKS_PER_STEP, now = Math.floor(Date.now() / 1000) } = {}) {
  if (!previous?.gaps?.length) return previous;
  const host = rpc.host?.() ?? null;
  if (previous.gapsTriedWith === host && now - (previous.gapsTriedAt ?? 0) < GAP_RETRY_SECONDS) return previous;
  const chain = structuredClone(previous);
  const [[from, to], ...rest] = chain.gaps;
  const end = Math.min(to, from + limit - 1);
  const results = await readRanges(rpc, splitRanges(from, end));
  const gaps = [];
  for (const { range, gap } of results) if (gap) addGap(gaps, range[0], range[1]);
  if (end < to) addGap(gaps, end + 1, to);
  chain.gaps = [...gaps, ...rest];
  addLogs(chain, results);
  await fillTimes(rpc, chain);
  if (results.some((r) => r.gap)) {
    chain.gapsTriedWith = host;
    chain.gapsTriedAt = now;
  }
  return chain;
}

export async function loadReserves(rpc, logs) {
  const owners = [...new Map(logs.map((log) => [lower(log.owner), log.owner])).values()];
  const known = new Map(logs.filter((log) => log.kind === "reserve").map((log) => [lower(log.owner), log.reserve]));
  const unknown = owners.filter((owner) => !known.has(lower(owner)));
  const probe = [...known.values()][0];
  const first = await rpc.values([
    ...unknown.map((owner) => ({ to: HUB, data: SEL.reserveOf + padAddress(owner) })),
    ...(probe ? [{ to: probe, data: SEL.vaultRegistry }, { to: probe, data: SEL.operator }, { to: probe, data: SEL.feeConfig }] : []),
  ]);
  unknown.forEach((owner, i) => first[i] && known.set(lower(owner), asAddress(first[i])));
  const reserves = owners.map((owner) => ({ owner, reserve: known.get(lower(owner)) })).filter((r) => r.reserve);
  if (!reserves.length) return { rows: [], vaults: [], operator: null, fee: null };
  const [registry, operator, feeConfig] = probe ? first.slice(unknown.length) : await rpc.values([{ to: reserves[0].reserve, data: SEL.vaultRegistry }, { to: reserves[0].reserve, data: SEL.operator }, { to: reserves[0].reserve, data: SEL.feeConfig }]);

  const second = await rpc.batch([
    ...(registry ? [{ to: asAddress(registry), data: SEL.vaultCount }] : []),
    ...(feeConfig ? [{ to: asAddress(feeConfig), data: SEL.feeBps }, { to: asAddress(feeConfig), data: SEL.feeRecipient }] : []),
    ...(operator ? [{ method: "eth_getBalance", params: [asAddress(operator), "latest"] }] : []),
  ]);
  const take = () => {
    const item = second.shift();
    return item?.result && item.result !== "0x" ? item.result : null;
  };
  const count = registry ? take() : null;
  const bps = feeConfig ? take() : null;
  const recipient = feeConfig ? take() : null;
  const operatorBalance = operator ? take() : null;
  const vaults = (await rpc.values(Array.from({ length: count ? hexNum(count) : 0 }, (_, i) => ({ to: asAddress(registry), data: SEL.vaults + padUint(i) })))).filter(Boolean).map(asAddress);

  const calls = [];
  for (const r of reserves) {
    calls.push({ to: USDC, data: SEL.balanceOf + padAddress(r.reserve) });
    for (const vault of vaults) {
      calls.push({ to: vault, data: SEL.balanceOf + padAddress(r.reserve) });
      calls.push({ to: r.reserve, data: SEL.vaultPrincipal + padAddress(vault) });
    }
  }
  if (recipient) calls.push({ to: USDC, data: SEL.balanceOf + padAddress(asAddress(recipient)) });
  const values = await rpc.values(calls);
  let k = 0;
  const shareCalls = [];
  const rows = reserves.map((r) => {
    const row = { owner: r.owner, reserve: r.reserve, idle: values[k] ? usdc(values[k]) : 0, principal: 0, inVault: 0, hasPrincipal: false };
    k++;
    for (const vault of vaults) {
      const shares = values[k] ? BigInt(values[k]) : 0n;
      const principal = values[k + 1];
      k += 2;
      row.principal += principal ? usdc(principal) : 0;
      row.hasPrincipal = row.hasPrincipal || principal !== null;
      if (shares > 0n) shareCalls.push({ row, vault, shares });
    }
    return row;
  });
  const recipientUsdc = recipient ? (values[k] ? usdc(values[k]) : 0) : null;
  const assets = await rpc.values(shareCalls.map((s) => ({ to: s.vault, data: SEL.convertToAssets + padUint(s.shares) })));
  shareCalls.forEach((s, i) => {
    if (assets[i]) s.row.inVault += usdc(assets[i]);
  });
  return {
    rows,
    vaults,
    operator: operator ? { address: asAddress(operator), eth: operatorBalance ? eth(operatorBalance) : null } : null,
    fee: feeConfig ? { config: asAddress(feeConfig), bps: bps ? hexNum(bps) : null, recipient: recipient ? asAddress(recipient) : null, recipientUsdc } : null,
  };
}
