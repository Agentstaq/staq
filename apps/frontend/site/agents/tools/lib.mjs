// Shared helpers. No dependencies, no keys: nothing here can sign or send.
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const A = {
  hub: '0xBAd52264820F196258728ddBd2B6eE9076042b5A',
  vault: '0xeE8F4eC5672F09119b96Ab6fB59C27E1b7e44b61',
  usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  weth: '0x4200000000000000000000000000000000000006',
  ethUsd: '0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70',
  kyberRouter: '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5',
  native: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE',
};
export const CHAIN = 8453;
export class Stop extends Error {}
export const stop = (m) => { throw new Stop(m); };
export const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
export const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || '');
export const isHash = (a) => /^0x[0-9a-fA-F]{64}$/.test(a || '');

// ---- keccak256
const M = (1n << 64n) - 1n, rot = (x, n) => n ? ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M : x;
const RC = (() => { const out = []; let r = 1; for (let i = 0; i < 24; i++) { let c = 0n; for (let j = 0; j < 7; j++) { if (r & 1) c |= 1n << BigInt((1 << j) - 1); r = r & 0x80 ? ((r << 1) ^ 0x171) : r << 1; } out.push(c); } return out; })();
export function keccak(input) {
  const bytes = typeof input === 'string' ? (input.startsWith('0x') ? Buffer.from(input.slice(2), 'hex') : Buffer.from(input)) : input;
  const rate = 136, p = Buffer.alloc(Math.floor(bytes.length / rate + 1) * rate);
  bytes.copy(p); p[bytes.length] ^= 1; p[p.length - 1] ^= 0x80;
  let s = Array(25).fill(0n);
  for (let o = 0; o < p.length; o += rate) {
    for (let i = 0; i < 17; i++) s[i] ^= p.readBigUInt64LE(o + i * 8);
    for (let r = 0; r < 24; r++) {
      const c = [0, 1, 2, 3, 4].map((x) => s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]);
      const d = [0, 1, 2, 3, 4].map((x) => c[(x + 4) % 5] ^ rot(c[(x + 1) % 5], 1));
      s = s.map((v, i) => v ^ d[i % 5]);
      const b = s.slice(); let x = 1, y = 0;
      for (let t = 0; t < 24; t++) { const nx = y, ny = (2 * x + 3 * y) % 5; b[nx + 5 * ny] = rot(s[x + 5 * y], ((t + 1) * (t + 2) / 2) % 64); x = nx; y = ny; }
      b[0] = s[0];
      s = b.map((v, i) => { const row = i - (i % 5); return v ^ (~b[row + (i + 1) % 5] & M & b[row + (i + 2) % 5]); });
      s[0] ^= RC[r];
    }
  }
  const out = Buffer.alloc(32); for (let i = 0; i < 4; i++) out.writeBigUInt64LE(s[i], i * 8);
  return '0x' + out.toString('hex');
}

// ---- tiny ABI
export const w = (v) => { const h = (typeof v === 'bigint' ? v.toString(16) : String(v).replace(/^0x/, '')).toLowerCase(); if (h.length > 64) stop('value too wide'); return h.padStart(64, '0'); };
export const enc = (sig, ...args) => keccak(sig).slice(0, 10) + args.map(w).join('');
export const big = (hex) => BigInt(!hex || hex === '0x' ? 0 : hex.slice(0, 66));
export const toAddr = (hex) => '0x' + hex.slice(-40);

// ---- network
export async function http(url, opts = {}) {
  let last;
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(opts.timeout || 15000) });
      const t = await r.text();
      if (!r.ok) { last = new Error(`${new URL(url).host} answered ${r.status}`); if (r.status < 500 && r.status !== 429) break; }
      else return JSON.parse(t);
    } catch (e) { last = new Error(`${new URL(url).host}: ${e.name === 'TimeoutError' ? 'too slow' : e.message}`); }
    await new Promise((s) => setTimeout(s, 700));
  }
  throw last;
}
const RPCS = [process.env.BASE_RPC_URL, 'https://mainnet.base.org', 'https://base-rpc.publicnode.com', 'https://base.drpc.org'].filter(Boolean);
export async function rpc(method, params) {
  let last;
  for (const u of RPCS) {
    try {
      const j = await http(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      if (j.error) { last = new Error(j.error.message); if (/revert/i.test(j.error.message)) throw Object.assign(last, { revert: true }); continue; }
      return j.result;
    } catch (e) { last = e; if (e.revert) throw e; }
  }
  throw last;
}
export const read = (to, data, block = 'latest') => rpc('eth_call', [{ to, data }, block]);
export const hasCode = async (a) => { const c = await rpc('eth_getCode', [a, 'latest']); return !!c && c !== '0x'; };

// Runs the calls in order against the live chain. Sends nothing.
export async function simulate(from, calls, stateOverrides) {
  const r = await rpc('eth_simulateV1', [{ blockStateCalls: [{ ...(stateOverrides && { stateOverrides }), calls: calls.map((c) => ({ from, to: c.to, data: c.data, value: c.value })) }] }, 'latest']);
  const res = r[0].calls;
  const bad = res.findIndex((c) => c.status !== '0x1');
  return { ok: bad < 0, failedStep: bad < 0 ? null : calls[bad].what, reason: bad < 0 ? null : (res[bad].error?.message || 'reverted'), res };
}

// ---- money
export function units(human, dec) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(human).replace(/[$,]/g, ''));
  if (!m) stop(`"${human}" is not an amount`);
  if ((m[2] || '').length > dec) stop(`too many decimals in ${human}`);
  return BigInt(m[1] + (m[2] || '').padEnd(dec, '0'));
}
export function human(v, dec, places = 6) {
  const s = v.toString().padStart(dec + 1, '0'), i = s.slice(0, s.length - dec), f = (dec ? s.slice(-dec) : '').slice(0, places).replace(/0+$/, '');
  return f ? `${i}.${f}` : i;
}
export const usd = (micros) => '$' + (micros < 10000n && micros > 0n ? human(micros, 6) : (Number(micros) / 1e6).toFixed(2));
export const hexv = (v) => '0x' + BigInt(v).toString(16);
export async function ethPrice() { // USD with 8 decimals, from Chainlink
  const d = await read(A.ethUsd, enc('latestRoundData()'));
  const px = big('0x' + d.slice(66, 130)), at = Number(big('0x' + d.slice(194, 258)));
  if (px <= 0n || Date.now() / 1000 - at > 7200) stop('the ETH price feed is out of date, so I stopped');
  return px;
}
export async function token(a) {
  if (same(a, A.native)) return { address: A.native, symbol: 'ETH', decimals: 18 };
  if (!(await hasCode(a))) stop(`${a} is not a token on Base`);
  const [d, s] = await Promise.all([read(a, enc('decimals()')), read(a, enc('symbol()')).catch(() => '0x')]);
  if (d === '0x') stop(`${a} is not a token on Base`);
  let symbol = '?';
  try { const b = Buffer.from(s.slice(2), 'hex'); symbol = b.length > 64 ? b.subarray(64, 64 + Number(big('0x' + b.subarray(32, 64).toString('hex')))).toString() : b.toString().replace(/\0/g, ''); } catch {}
  return { address: a, symbol: symbol.replace(/[^\x20-\x7e]/g, '?').slice(0, 20), decimals: Number(big(d)) };
}
export const balance = async (t, who) => same(t, A.native) ? BigInt(await rpc('eth_getBalance', [who, 'latest'])) : big(await read(t, enc('balanceOf(address)', who)));

// ---- settings: plain preferences, never secrets
export const HOME = process.env.AGENT_PACK_HOME || join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
const file = (n) => join(HOME, n);
export const load = (n, d) => { if (!existsSync(file(n))) return d; try { return JSON.parse(readFileSync(file(n), 'utf8')); } catch { stop(`${file(n)} is damaged. Fix or remove it before going on.`); } };
export const store = (n, v) => { mkdirSync(HOME, { recursive: true }); writeFileSync(file(n) + '.tmp', JSON.stringify(v, null, 2)); renameSync(file(n) + '.tmp', file(n)); };
