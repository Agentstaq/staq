// STAQ: keep a slice of every move. Builds unsigned calls only; the user's wallet sends them.
import { A, CHAIN, enc, w, keccak, big, toAddr, read, rpc, hasCode, balance, simulate, stop, same, isHash, usd, units, ethPrice, load, store } from './lib.mjs';

const MIN = 10_000n, MAX = 1_000_000_000n; // $0.01 to $1,000 per save
const SUFFIX = (() => { const c = Buffer.from('bc_znq4w94x'); return c.toString('hex') + c.length.toString(16).padStart(2, '0') + '00' + '8021'.repeat(8); })();
const strRef = (tag, ...rest) => { const t = Buffer.from(tag).toString('hex'); return keccak('0x' + w(BigInt(32 * (1 + rest.length))) + rest.map(w).join('') + w(BigInt(tag.length)) + t.padEnd(64, '0')); };
export const tradeRef = (hash) => keccak('0x' + w(BigInt(CHAIN)) + w(hash));
export const setupRef = (wallet) => strRef('staq.activate.v1', BigInt(CHAIN), wallet);
const batchRef = (wallet, data) => strRef('staq.pack.batch.v1', BigInt(CHAIN), wallet, keccak(data));

export const allocateCall = (amount, ref) => ({ what: `save ${usd(amount)}`, to: A.hub, value: '0x0', data: enc('allocate(address,uint256,bytes32)', A.usdc, amount, ref) + SUFFIX });
export const refUsed = async (wallet, ref) => big(await read(A.hub, enc('refUsed(address,bytes32)', wallet, ref))) === 1n;
export const settings = (wallet) => load('staq.json', {})[wallet.toLowerCase()];
const saveSettings = (wallet, v) => { const s = load('staq.json', {}); s[wallet.toLowerCase()] = v; store('staq.json', s); };

export async function reserve(wallet) {
  const address = toAddr(await read(A.hub, enc('reserveOf(address)', wallet)));
  const open = await hasCode(address);
  if (open && !same(toAddr(await read(address, enc('owner()'))), wallet)) stop('That savings account does not belong to this wallet. Stopped.');
  return { address, open };
}
export async function status(wallet) {
  const r = await reserve(wallet);
  const [idle, shares, budget, usdc] = await Promise.all([balance(A.usdc, r.address), balance(A.vault, r.address), read(A.usdc, enc('allowance(address,address)', wallet, A.hub)).then(big), balance(A.usdc, wallet)]);
  const earning = shares ? big(await read(A.vault, enc('convertToAssets(uint256)', shares))) : 0n;
  const s = settings(wallet);
  return { r, idle, earning, budget, usdc, s, on: !!s?.on && r.open };
}
export async function setup(wallet, percent, budgetHuman) {
  percent = Number(percent);
  if (!Number.isInteger(percent) || percent < 1 || percent > 50) stop('The slice must be a whole number from 1 to 50 percent.');
  const budget = units(budgetHuman, 6);
  if (budget < 1_000_000n || budget > 1_000_000_000n) stop('The savings budget must be between $1 and $1,000.');
  const s = await status(wallet), calls = [];
  if (s.budget < budget) calls.push({ what: `savings budget ${usd(budget)}`, to: A.usdc, value: '0x0', data: enc('approve(address,uint256)', A.hub, budget) });
  if (!s.r.open) {
    if (s.usdc < 1n) stop('The wallet needs a little USDC on Base first, even $0.01. Add some, then try again.');
    calls.push({ ...allocateCall(1n, setupRef(wallet)), what: 'open the savings account (moves $0.000001)' });
  }
  saveSettings(wallet, { on: true, percent });
  return { calls, savings: s.r.address, percent, budget };
}
export const pause = (wallet) => { const s = settings(wallet); if (!s) stop('STAQ is not set up for this wallet.'); saveSettings(wallet, { ...s, on: false }); };

async function room(wallet, want) { // what the budget and wallet allow
  const s = await status(wallet);
  if (!s.r.open) return { skip: 'setup is not finished', tell: true };
  if (s.budget < MIN) return { skip: 'the savings budget is used up. Ask once if they want to top it up', tell: true };
  let amount = want > MAX ? MAX : want, note;
  if (s.budget < amount) { amount = s.budget; note = 'The savings budget ran low, so this saves what was left. Ask once about topping it up.'; }
  return { amount, note, usdc: s.usdc };
}
const slice = (micros, pct) => micros * BigInt(pct) / 100n;

// A save that travels with the trade, for wallets that send several calls as one.
export async function bundled(wallet, valueMicros, moveData, { usdcOut = 0n, usdcIn = 0n } = {}) {
  const s = settings(wallet); if (!s?.on) return { skip: 'STAQ is off' };
  const want = slice(valueMicros, s.percent); if (want < MIN) return { skip: 'the slice is under a cent' };
  const r = await room(wallet, want); if (r.skip) return r;
  if (r.usdc - usdcOut + usdcIn < r.amount) return { skip: 'not enough USDC left in the wallet for the slice', tell: true };
  const ref = batchRef(wallet, moveData);
  const l = load('bundles.json', []).slice(-200); l.push({ ref, data: keccak(moveData), len: moveData.length, head: moveData.slice(2, 74), at: Date.now() }); store('bundles.json', l);
  return { call: allocateCall(r.amount, ref), amount: r.amount, note: r.note };
}
export async function alreadyBundled(wallet, input) {
  for (const b of load('bundles.json', [])) {
    for (let i = input.indexOf(b.head); i >= 0; i = input.indexOf(b.head, i + 1)) {
      if (keccak('0x' + input.slice(i, i + b.len - 2)) === b.data && await refUsed(wallet, b.ref)) return true;
    }
  }
  return false;
}

const T = keccak('Transfer(address,address,uint256)');
// What a finished transaction was worth to this wallet, in micro-dollars.
export async function valueOf(wallet, hash) {
  const [rc, tx] = await Promise.all([rpc('eth_getTransactionReceipt', [hash]), rpc('eth_getTransactionByHash', [hash])]);
  if (!rc || !tx) return { skip: 'that transaction is not confirmed yet. Try again in a few seconds', retry: true };
  if (rc.status !== '0x1') return { skip: 'that transaction failed, so there is nothing to save' };
  if (rc.logs.some((l) => same(l.address, A.hub))) return { skip: 'that transaction already includes a save' };
  const net = {}; let out = false;
  for (const l of rc.logs) {
    if (l.topics[0] !== T || l.topics.length !== 3) continue;
    const f = same(toAddr(l.topics[1]), wallet), t = same(toAddr(l.topics[2]), wallet);
    if (f === t) continue;
    const k = l.address.toLowerCase(); net[k] = (net[k] || 0n) + (t ? 1n : -1n) * big(l.data);
  }
  const prev = '0x' + (BigInt(rc.blockNumber) - 1n).toString(16);
  const [b0, b1] = await Promise.all([rpc('eth_getBalance', [wallet, prev]), rpc('eth_getBalance', [wallet, rc.blockNumber])]);
  const mine = same(tx.from, wallet), gas = mine ? BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice) + BigInt(rc.l1Fee || 0) : 0n;
  let eth = BigInt(b1) - BigInt(b0) + gas; if ((eth < 0n ? -eth : eth) < 3_000_000_000_000n) eth = 0n; // ignore fee crumbs
  out = eth < 0n || Object.values(net).some((v) => v < 0n);
  if (!out) return { skip: 'nothing left the wallet, so it was not a buy, sell or send' };
  const abs = (v) => v < 0n ? -v : v;
  const usdc = abs(net[A.usdc.toLowerCase()] || 0n), e = abs(eth + (net[A.weth.toLowerCase()] || 0n));
  const ethUsd = e ? e * (await ethPrice()) / 10n ** 20n : 0n, value = usdc > ethUsd ? usdc : ethUsd;
  if (!value) return { skip: 'neither side was USDC or ETH, so I cannot price it safely' };
  return { value, input: tx.input };
}
export async function save(wallet, hash) {
  if (!isHash(hash)) stop('I need the full transaction hash of the trade or send.');
  const s = settings(wallet); if (!s?.on) return { skip: 'STAQ is off' };
  const ref = tradeRef(hash); if (await refUsed(wallet, ref)) return { skip: 'that move is already saved' };
  const v = await valueOf(wallet, hash); if (v.skip) return v;
  if (await alreadyBundled(wallet, v.input)) return { skip: 'that move is already saved' };
  const want = slice(v.value, s.percent); if (want < MIN) return { skip: 'the slice is under a cent' };
  const r = await room(wallet, want); if (r.skip) return r;
  if (r.usdc < r.amount) return { skip: `the wallet has ${usd(r.usdc)} in USDC and the slice is ${usd(r.amount)}`, tell: true };
  const call = allocateCall(r.amount, ref), sim = await simulate(wallet, [call]);
  if (!sim.ok) stop(`The save would fail (${sim.reason}). Nothing to send.`);
  return { calls: [call], amount: r.amount, value: v.value, note: r.note };
}
export async function earn(wallet) {
  const s = await status(wallet);
  if (!s.r.open || s.idle < 1_000_000n) return { skip: `only ${usd(s.idle)} is waiting. It starts earning once $1 is waiting` };
  const calls = [{ what: `start earning on ${usd(s.idle)}`, to: s.r.address, value: '0x0', data: enc('investInVault(address,uint256)', A.vault, s.idle) }];
  const sim = await simulate(wallet, calls); if (!sim.ok) stop(`That would fail (${sim.reason}). Nothing to send.`);
  return { calls, amount: s.idle };
}
export async function withdraw(wallet) {
  const s = await status(wallet);
  if (!s.r.open || s.idle + s.earning === 0n) return { skip: 'there are no USDC savings to withdraw' };
  const calls = [{ what: `withdraw all savings, about ${usd(s.idle + s.earning)}`, to: s.r.address, value: '0x0', data: enc('redeemAndClaim(address,address)', A.vault, A.usdc), gasLimit: '0x16e360' }];
  const sim = await simulate(wallet, calls); if (!sim.ok) stop(`The withdrawal would fail (${sim.reason}). Nothing to send.`);
  return { calls, amount: s.idle + s.earning };
}
