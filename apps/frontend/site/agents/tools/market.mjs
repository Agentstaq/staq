// Finding and checking. Read-only.
import { A, http, rpc, token, isAddr, hasCode, stop, same, keccak, w, toAddr, big, human, enc, balance, simulate, ethPrice } from './lib.mjs';
const clean = (s) => String(s ?? '').replace(/[^\x20-\x7e]/g, '?').slice(0, 40);
const n = (x) => Number(x) || 0;
export const KNOWN = { ETH: A.native, WETH: A.weth, USDC: A.usdc };
const DOZEN = '0x4d96130C590aE8e40fFA863b5e10AD8e198a7342'; // an index of tokenized stocks
// Real tokenized stocks are on Keldrin's list. No clear answer counts as a stock, so the location question still gets asked.
export async function isStock(a) {
  if (same(a, DOZEN)) return true;
  if (!/^0xb2000000000000000000/i.test(a)) return false;
  try { const j = await http('https://usekeldrin.co/v1/assets'); return !j.data?.length || j.data.some((x) => same(x.contract_address, a)); } catch { return true; }
}

const pairsOf = async (a) => ((await http(`https://api.dexscreener.com/latest/dex/tokens/${a}`)).pairs || []).filter((p) => p.chainId === 'base');
export async function resolve(q) {
  if (isAddr(q)) return q;
  const k = KNOWN[String(q).replace('$', '').toUpperCase()]; if (k) return k;
  const c = await candidates(q);
  stop(c.length ? `"${clean(q)}" is a name, and names can be faked. Show these to the user, let them pick one, then use its address:\n` + c.map((x) => `  ${x.symbol}  ${x.address}  liquidity $${x.liquidity.toLocaleString('en-US')}`).join('\n') : `No token called "${clean(q)}" found on Base. Ask for its address.`);
}
export async function candidates(q) {
  const j = await http(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(String(q).replace('$', ''))}`), by = {};
  for (const p of j.pairs || []) if (p.chainId === 'base') for (const t of [p.baseToken]) {
    const k = t.address.toLowerCase(); by[k] ||= { symbol: clean(t.symbol), address: t.address, liquidity: 0 }; by[k].liquidity += Math.round(n(p.liquidity?.usd));
  }
  return Object.values(by).sort((a, b) => b.liquidity - a.liquidity).slice(0, 5);
}
export async function market(a) {
  const ps = await pairsOf(same(a, A.native) ? A.weth : a), mine = ps.filter((p) => same(p.baseToken.address, same(a, A.native) ? A.weth : a)).sort((x, y) => n(y.liquidity?.usd) - n(x.liquidity?.usd));
  if (!mine.length) return null;
  const p = mine[0], born = Math.min(...mine.map((x) => x.pairCreatedAt || Infinity));
  return { priceUsd: n(p.priceUsd), change24h: n(p.priceChange?.h24), liquidity: Math.round(mine.reduce((s, x) => s + n(x.liquidity?.usd), 0)), volume24h: Math.round(mine.reduce((s, x) => s + n(x.volume?.h24), 0)), buys24h: n(p.txns?.h24?.buys), sells24h: n(p.txns?.h24?.sells), ageDays: isFinite(born) ? Math.floor((Date.now() - born) / 864e5) : null };
}
export async function check(a) {
  if (!isAddr(a)) stop('I need the token address to check it.');
  if (!(await hasCode(a))) stop(`${a} is not a token on Base`);
  const [t, m, g] = await Promise.all([token(a), market(a).catch(() => undefined), http(`https://api.gopluslabs.io/api/v1/token_security/8453?contract_addresses=${a}`).then((j) => j.result?.[a.toLowerCase()]).catch(() => undefined)]);
  const bad = [], care = [], y = (k) => g?.[k] === '1', pct = (v) => Math.round(n(v) * 1000) / 10;
  if (!g || !Object.keys(g).length) care.push('the safety scan had no answer, so treat it as unknown');
  else {
    if (y('is_honeypot')) bad.push('honeypot: you may not be able to sell');
    if (y('cannot_sell_all')) bad.push('you cannot sell all of it');
    if (y('cannot_buy')) bad.push('buying is blocked');
    if (pct(g.sell_tax) > 10) bad.push(`${pct(g.sell_tax)}% tax when you sell`); else if (pct(g.sell_tax) > 0) care.push(`${pct(g.sell_tax)}% tax when you sell`);
    if (pct(g.buy_tax) > 10) bad.push(`${pct(g.buy_tax)}% tax when you buy`); else if (pct(g.buy_tax) > 0) care.push(`${pct(g.buy_tax)}% tax when you buy`);
    if (y('owner_change_balance')) bad.push('the owner can change balances');
    if (y('hidden_owner')) care.push('it has a hidden owner');
    if (y('is_mintable')) care.push('more can be minted');
    if (y('transfer_pausable')) care.push('transfers can be paused');
    if (y('is_blacklisted')) care.push('wallets can be blocked');
    if (g.is_open_source === '0') care.push('the code is not public');
    if (y('is_proxy')) care.push('the code can be changed');
    if (pct(g.creator_percent) > 10) care.push(`the creator holds ${pct(g.creator_percent)}%`);
  }
  if (/^0xb2000000000000000000/i.test(a)) care.push('Base B20 token: its issuer may be able to pause, freeze or mint');
  if (m === undefined) care.push('market data did not answer'); else if (!m) bad.push('no market found on Base');
  else {
    if (m.liquidity < 5000) bad.push(`only $${m.liquidity} of liquidity`); else if (m.liquidity < 50000) care.push(`thin liquidity: $${m.liquidity.toLocaleString('en-US')}`);
    if (m.ageDays !== null && m.ageDays < 7) care.push(`only ${m.ageDays} day(s) old`);
    if (m.buys24h > 50 && m.sells24h < m.buys24h / 20) bad.push('almost nobody has sold in 24 hours');
  }
  const about = await pairsOf(a).then((ps) => ps.find((p) => same(p.baseToken.address, a))).catch(() => null);
  return { token: { name: clean(about?.baseToken?.name) || null, ...t }, links: [...(about?.info?.websites || []), ...(about?.info?.socials || [])].map((x) => String(x.url || '').slice(0, 120)).slice(0, 4), market: m || null, holders: n(g?.holder_count) || null, verdict: bad.length ? 'STOP' : care.length ? 'CAREFUL' : 'NO RED FLAGS FOUND', bad, care };
}
export async function movers() {
  const j = await http('https://api.geckoterminal.com/api/v2/networks/base/trending_pools?include=base_token&page=1'), seen = new Set(), out = [];
  const tok = Object.fromEntries((j.included || []).filter((x) => x.type === 'token').map((x) => [x.id, x.attributes]));
  for (const p of j.data) {
    const t = tok[p.relationships.base_token.data.id]; if (!t || seen.has(t.address) || [A.usdc, A.weth].some((x) => same(x, t.address))) continue; seen.add(t.address);
    const a = p.attributes, liq = Math.round(n(a.reserve_in_usd)), vol = Math.round(n(a.volume_usd?.h24)), age = Math.floor((Date.now() - Date.parse(a.pool_created_at)) / 864e5), flags = [];
    if (liq < 50000) flags.push('thin'); if (age < 7) flags.push(`${age}d old`); if (liq && vol / liq > 20) flags.push('volume looks unusual'); if (n(a.price_change_percentage?.h24) > 100) flags.push('already up a lot');
    out.push({ symbol: clean(t.symbol), address: t.address, change24h: n(a.price_change_percentage?.h24), volume24h: vol, liquidity: liq, flags });
  }
  return out.slice(0, 10);
}
export async function stock(q) {
  const id = String(q).replace('$', ''); if (!/^(0x[0-9a-fA-F]{40}|[A-Za-z.]{1,8})$/.test(id)) stop('Give a ticker like NVDA, or the token address.');
  const c = (await http(`https://usekeldrin.co/v1/assets/${id}/check`)).data;
  return { symbol: c.symbol, address: c.token, status: c.status, passed: c.counts?.pass, notPassed: (c.checks || []).filter((x) => !['pass', 'info'].includes(x.result)).map((x) => `${x.id}: ${clean2(x.detail)}`), notes: (c.checks || []).filter((x) => x.result === 'info' || ['nav', 'official_nav', 'dex_price', 'nav_dex_gap'].includes(x.id)).map((x) => `${x.id}: ${clean2(x.detail)}`), source: 'Checked by Keldrin. Facts, not advice.' };
}
const clean2 = (s) => String(s ?? '').replace(/[^\x20-\x7e]/g, ' ').slice(0, 300);
// Recent token moves, straight from the chain: about the last two and a half hours.
export async function watch(a) {
  if (!isAddr(a)) stop('I need the full wallet address.');
  if (!process.env.BASE_RPC_URL) stop(`Free Base servers do not allow this. Open https://basescan.org/address/${a}#tokentxns in the browser instead, or set BASE_RPC_URL to a Base server that allows it.`);
  const T = keccak('Transfer(address,address,uint256)'), me = '0x' + w(a), now = parseInt(await rpc('eth_blockNumber', []), 16), SPAN = 9000, jobs = [];
  for (let i = 0; i < 5; i++) for (const topics of [[T, me], [T, null, me]]) jobs.push(rpc('eth_getLogs', [{ fromBlock: '0x' + (now - SPAN * (i + 1) + 1).toString(16), toBlock: '0x' + (now - SPAN * i).toString(16), topics }]));
  const logs = (await Promise.all(jobs)).flat().filter((l) => l.topics.length === 3).sort((x, y) => parseInt(y.blockNumber, 16) - parseInt(x.blockNumber, 16)).slice(0, 15), info = {};
  for (const t of new Set(logs.map((l) => l.address))) info[t] = await token(t).catch(() => ({ symbol: '?', decimals: 18 }));
  return logs.map((l) => ({ minutesAgo: Math.round((now - parseInt(l.blockNumber, 16)) * 0.2 / 60), way: same(toAddr(l.topics[2]), a) ? 'in' : 'out', amount: human(big(l.data), info[l.address].decimals, 4), symbol: info[l.address].symbol, token: l.address, tx: l.transactionHash }));
}
export async function ask(question) {
  if (/0x[0-9a-fA-F]{64}/.test(question)) stop('That looks like a private key or hash. I will not send it anywhere.');
  const r = await http('https://www.tryskopos.xyz/api/chat', { method: 'POST', timeout: 45000, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: question.slice(0, 500), anonId: crypto.randomUUID(), format: 'text' }) });
  return String(r.text || '').slice(0, 3000);
}

// What a wallet holds: ETH, USDC, the busiest Base tokens, tokenized stocks and any address you add. Read straight from the chain.
export async function holdings(who, extra = []) {
  if (!isAddr(who)) stop('I need the full wallet address.');
  const bad = extra.filter((x) => !isAddr(x)); if (bad.length) stop(`${bad[0]} is not a token address`);
  const pools = (path, p) => http(`https://api.geckoterminal.com/api/v2/networks/base/${path}?include=base_token&page=${p}`).then((j) => (j.included || []).filter((x) => x.type === 'token').map((x) => x.attributes.address)).catch(() => []);
  const [eth, px, ...lists] = await Promise.all([balance(A.native, who), ethPrice().catch(() => null), pools('pools', 1), pools('pools', 2), pools('trending_pools', 1), http('https://usekeldrin.co/v1/assets').then((j) => (j.data || []).map((x) => x.contract_address)).catch(() => [])]);
  const all = [...new Map([A.usdc, A.weth, DOZEN, ...extra, ...lists.flat()].filter(isAddr).map((x) => [x.toLowerCase(), x])).values()], found = [];
  for (let i = 0; i < all.length; i += 60) {
    const part = all.slice(i, i + 60), { res } = await simulate(who, part.map((to) => ({ to, value: '0x0', data: enc('balanceOf(address)', who) })));
    part.forEach((a, k) => { if (res[k]?.status === '0x1' && res[k].returnData?.length === 66 && big(res[k].returnData) > 0n) found.push([a, big(res[k].returnData)]); });
  }
  const rows = await Promise.all(found.map(async ([a, v]) => {
    const [t, mk] = await Promise.all([token(a), same(a, A.usdc) ? { priceUsd: 1 } : market(a).catch(() => null)]), amount = human(v, t.decimals, 6);
    return { symbol: clean(t.symbol), address: a, amount, usd: mk ? Math.round(Number(amount) * mk.priceUsd * 100) / 100 : null };
  }));
  const ethUsd = px ? Math.round(Number(human(eth, 18, 8)) * Number(px) / 1e6) / 100 : null;
  return { address: who, tokens: [{ symbol: 'ETH', amount: human(eth, 18, 6), usd: ethUsd }, ...rows.sort((x, y) => (y.usd ?? 0) - (x.usd ?? 0))], totalUsd: Math.round(((ethUsd || 0) + rows.reduce((s, x) => s + (x.usd || 0), 0)) * 100) / 100, checked: all.length + 1, note: `This looked for ETH and ${all.length} known tokens, not every token on Base. Add a token's address to include it. Full list: https://basescan.org/address/${who}` };
}
