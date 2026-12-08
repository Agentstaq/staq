export const RPC = "https://base-rpc.publicnode.com";
export const HUB = "0xBAd52264820F196258728ddBd2B6eE9076042b5A";
export const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const NATIVE = "0x0000000000000000000000000000000000000000";
export const HUB_DEPLOY_BLOCK = 51522161;
export const CHUNK = 50000;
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const lower = (a) => String(a).toLowerCase();
export const hexNum = (h) => parseInt(h, 16);
const word = (hex, i = 0) => "0x" + hex.slice(2 + i * 64, 2 + (i + 1) * 64);
const asAddress = (w) => "0x" + w.slice(-40);
const padAddress = (a) => lower(a).replace(/^0x/, "").padStart(64, "0");
const padUint = (n) => BigInt(n).toString(16).padStart(64, "0");

let rpcId = 0;
export async function rpc(method, params, tries = 4) {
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

export async function batchCall(calls) {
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

export function loadCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (cached && cached.hub === HUB) return cached;
  } catch {}
  return { hub: HUB, next: HUB_DEPLOY_BLOCK, logs: [], gaps: [], times: {} };
}

export function saveCache(cache) {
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

export async function scan(cache, head, onProgress) {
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


export const usdc = (amount) => Number(BigInt(amount)) / 1e6;
export const eth = (amount) => Number(BigInt(amount)) / 1e18;

export async function loadReserves(logs) {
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


export async function chainHead() {
  const headHex = await rpc("eth_blockNumber", []);
  const [block] = await batchCall([{ method: "eth_getBlockByNumber", params: [headHex, false] }]);
  const seenAt = Math.floor(Date.now() / 1000);
  return { number: hexNum(headHex), ts: block ? hexNum(block.timestamp) : seenAt, seenAt };
}
