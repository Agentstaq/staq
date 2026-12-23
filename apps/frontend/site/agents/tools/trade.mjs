// Builds a trade or a send. Never signs, never sends.
import { A, enc, http, token, balance, simulate, units, human, usd, hexv, stop, same, isAddr, ethPrice, hasCode } from './lib.mjs';
import { resolve, check, isStock } from './market.mjs';
import { bundled } from './staq.mjs';
const K = 'https://aggregator-api.kyberswap.com/base/api/v1', H = { 'x-client-id': 'agent-pack' };
const micros = (x) => BigInt(Math.round(Number(x || 0) * 1e6));

export async function trade(wallet, from, to, amount, { slippage = 100, bundle = false, regionOk = false } = {}) {
  slippage = Number(slippage); if (!Number.isInteger(slippage) || slippage < 5 || slippage > 500) stop('Slippage must be from 5 to 500 (that is 0.05% to 5%).');
  const [fa, ta] = [await resolve(from), await resolve(to)]; if (same(fa, ta)) stop('Those are the same token.');
  if (!regionOk && (await Promise.all([fa, ta].map(isStock))).some(Boolean)) stop('This is a tokenized stock. They are not offered in the US, the UK and some other places. Ask the user if they are allowed to trade them where they live. If yes, run it again with --region-ok');
  const [f, t, bal] = await Promise.all([token(fa), token(ta), balance(fa, wallet)]);
  const amt = String(amount).toLowerCase() === 'all' ? (same(fa, A.native) ? stop('Keep some ETH for fees. Give an amount instead of "all".') : bal) : units(amount, f.decimals);
  if (amt <= 0n) stop('The amount is zero.');
  if (bal < amt) stop(`The wallet has ${human(bal, f.decimals)} ${f.symbol}, which is less than ${human(amt, f.decimals)}.`);
  const plain = [A.usdc, A.weth, A.native];
  const safety = plain.some((x) => same(x, ta)) ? null : await check(ta);
  if (safety?.verdict === 'STOP') stop(`I will not build this buy: ${safety.bad.join('; ')}.`);
  const q = (await http(`${K}/routes?tokenIn=${fa}&tokenOut=${ta}&amountIn=${amt}`, { headers: H })).data;
  if (!q?.routeSummary) stop('No route found for that trade.');
  const inUsd = micros(q.routeSummary.amountInUsd), outUsd = micros(q.routeSummary.amountOutUsd);
  const lossBps = inUsd > 0n && outUsd > 0n ? Number((inUsd - outUsd) * 10000n / inUsd) : null;
  if (lossBps !== null && lossBps > 1000) stop(`This trade would lose ${(lossBps / 100).toFixed(1)}% to thin liquidity. Try a smaller amount.`);
  const b = (await http(`${K}/route/build`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ routeSummary: q.routeSummary, sender: wallet, recipient: wallet, slippageTolerance: slippage, deadline: Math.floor(Date.now() / 1000) + 1200, source: 'agent-pack' }) })).data;
  if (!same(b.routerAddress, A.kyberRouter)) stop('The swap router is not the one this pack trusts. Stopped.');
  const isEth = same(fa, A.native); if (BigInt(b.transactionValue || 0) !== (isEth ? amt : 0n) || BigInt(b.amountIn) !== amt) stop('The swap data does not match the amount asked for. Stopped.');
  const out = BigInt(b.amountOut), min = out * BigInt(10000 - slippage) / 10000n;
  const calls = [];
  if (!isEth) calls.push({ what: `let the swap use exactly ${human(amt, f.decimals)} ${f.symbol}`, to: fa, value: '0x0', data: enc('approve(address,uint256)', A.kyberRouter, amt) });
  calls.push({ what: `swap ${human(amt, f.decimals)} ${f.symbol} for about ${human(out, t.decimals)} ${t.symbol}`, to: A.kyberRouter, value: hexv(isEth ? amt : 0n), data: b.data });
  const value = same(fa, A.usdc) ? amt : same(ta, A.usdc) ? out : isEth || same(fa, A.weth) ? amt * (await ethPrice()) / 10n ** 20n : 0n;
  let slice; if (bundle) { slice = value ? await bundled(wallet, value, b.data, { usdcOut: same(fa, A.usdc) ? amt : 0n, usdcIn: same(ta, A.usdc) ? min : 0n }) : { skip: 'save it after the trade instead' }; if (slice.call) calls.push(slice.call); }
  const sim = await simulate(wallet, calls); if (!sim.ok) stop(`The trade would fail at "${sim.failedStep}" (${sim.reason}). Nothing to send.`);
  return { from: { ...f, amount: human(amt, f.decimals), usd: usd(inUsd) }, to: { ...t, about: human(out, t.decimals), atLeast: human(min, t.decimals), usd: usd(outUsd) }, cost: lossBps === null ? 'unknown' : `${(lossBps / 100).toFixed(2)}%`, safety: safety && { verdict: safety.verdict, care: safety.care }, slice, calls };
}
export async function send(wallet, tok, to, amount, { bundle = false } = {}) {
  if (!isAddr(to)) stop('I need the full 0x address to send to. Never guess it.');
  if (same(to, wallet)) stop('That is the same wallet.'); if (/^0x0{40}$/i.test(to)) stop('That address would destroy the money.');
  const a = await resolve(tok), t = await token(a), amt = units(amount, t.decimals), bal = await balance(a, wallet);
  if (amt <= 0n) stop('The amount is zero.'); if (same(to, a)) stop('That is the token contract, not a person. Money sent there is lost.');
  if (bal < amt) stop(`The wallet has ${human(bal, t.decimals)} ${t.symbol}, which is less than ${human(amt, t.decimals)}.`);
  const isEth = same(a, A.native), what = `send ${human(amt, t.decimals)} ${t.symbol} to ${to}`;
  const calls = [isEth ? { what, to, value: hexv(amt), data: '0x' } : { what, to: a, value: '0x0', data: enc('transfer(address,uint256)', to, amt) }];
  let slice; const value = same(a, A.usdc) ? amt : isEth || same(a, A.weth) ? amt * (await ethPrice()) / 10n ** 20n : 0n;
  // Plain ETH sends carry no data to recognise later, so their slice always goes after.
  if (bundle) { slice = value && !isEth ? await bundled(wallet, value, calls[0].data, { usdcOut: same(a, A.usdc) ? amt : 0n }) : { skip: 'save it after the send instead' }; if (slice.call) calls.push(slice.call); }
  const contract = await hasCode(to), sim = await simulate(wallet, calls); if (!sim.ok) stop(`The send would fail (${sim.reason}). Nothing to send.`);
  return { token: t, amount: human(amt, t.decimals), to, warning: contract ? 'That address is a contract or smart wallet. Make sure it is right.' : null, slice, calls };
}
