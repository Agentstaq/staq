import { AUTO_SAVE, STAQ_TOKEN, STOCK_INDEX, lower } from "./chain.js";
import { getJson } from "./fetching.js";

const GECKO = "https://api.geckoterminal.com/api/v2/networks/base/tokens";
const SEL = { hub: "0x365a86fc", operator: "0x570ca735" };
const number = (value) => (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value));
const asAddress = (value) => "0x" + value.slice(-40);

function answered(result, what) {
  if (!result.ok) throw new Error(`${what} answered ${result.error || `HTTP ${result.status}`}`);
  return result.body;
}

export function readIndexView(body) {
  if (lower(body?.address) !== lower(STOCK_INDEX) || !Array.isArray(body.components)) throw new Error("Bankr described another index");
  return {
    name: body.name,
    symbol: body.symbol,
    navUsd: number(body.navUsd),
    navPerShareUsd: number(body.navPerShareUsd),
    navAsOf: Date.parse(body.navAsOf) / 1000 || null,
    supply: number(body.circulatingSupplyRaw) === null ? null : Number(BigInt(body.circulatingSupplyRaw)) / 1e18,
    createdAt: Date.parse(body.createdAt) / 1000 || null,
    buysBlocked: body.status?.buysBlocked ?? null,
    marketOpen: body.status?.marketOpen ?? null,
    feeBps: number(body.feeBps),
    stocks: body.components.map((c) => ({ token: c.address, symbol: c.symbol, name: c.name, weightBps: number(c.currentBps), targetBps: number(c.targetBps), valueUsd: number(c.valueUsd), priceSource: c.priceSource ?? null, state: c.state ?? null })),
  };
}

export function readIndexMarket(body) {
  const token = body?.data?.attributes;
  if (lower(token?.address) !== lower(STOCK_INDEX)) throw new Error("GeckoTerminal described another token");
  const pools = (body.included || []).filter((entry) => entry.type === "pool").map((entry) => entry.attributes);
  const main = pools[0];
  return {
    priceUsd: number(token.price_usd),
    volume24hUsd: number(token.volume_usd?.h24),
    change24hPct: number(main?.price_change_percentage?.h24),
    buys24h: main ? pools.reduce((sum, pool) => sum + (number(pool.transactions?.h24?.buys) ?? 0), 0) : null,
    sells24h: main ? pools.reduce((sum, pool) => sum + (number(pool.transactions?.h24?.sells) ?? 0), 0) : null,
  };
}

export function readIndexHolders(body) {
  const holders = body?.data?.attributes?.holders;
  if (number(holders?.count) === null) throw new Error("GeckoTerminal gave no holder count");
  return { count: number(holders.count), asOf: Date.parse(holders.last_updated) / 1000 || null };
}

export function readTokenMarket(pairs) {
  const own = (Array.isArray(pairs) ? pairs : []).filter((pair) => lower(pair.baseToken?.address) === lower(STAQ_TOKEN));
  if (!own.length) throw new Error("DexScreener listed no pool");
  const liquidity = (pair) => number(pair.liquidity?.usd) ?? 0;
  const [main] = [...own].sort((a, b) => liquidity(b) - liquidity(a));
  const total = (read) => own.reduce((sum, pair) => sum + (number(read(pair)) ?? 0), 0);
  return {
    symbol: main.baseToken.symbol,
    url: main.url,
    pools: own.length,
    priceUsd: number(main.priceUsd),
    change24hPct: number(main.priceChange?.h24),
    marketCapUsd: number(main.marketCap ?? main.fdv),
    liquidityUsd: total(liquidity),
    volume24hUsd: total((pair) => pair.volume?.h24),
    buys24h: total((pair) => pair.txns?.h24?.buys),
    sells24h: total((pair) => pair.txns?.h24?.sells),
    launchedAt: number(main.pairCreatedAt) ? Math.floor(main.pairCreatedAt / 1000) : null,
  };
}

async function readAutoSave(rpc) {
  const [hub, operator] = (await rpc.required([SEL.hub, SEL.operator].map((data) => ({ to: AUTO_SAVE, data })))).map(asAddress);
  const [balance] = await rpc.batch([{ method: "eth_getBalance", params: [operator, "latest"] }]);
  if (!balance?.result) throw new Error("The operator's balance could not be read");
  return { hub, operator, operatorEth: Number(BigInt(balance.result)) / 1e18 };
}

export async function readProducts(rpc, previous, { fetchImpl = fetch, now = Math.floor(Date.now() / 1000) } = {}) {
  const read = async (url, what, pick) => pick(answered(await getJson(url, {}, fetchImpl), what));
  const sources = {
    index: () => read(`https://api.bankr.bot/indexes/${STOCK_INDEX}?chain=base`, "Bankr", readIndexView),
    indexMarket: () => read(`${GECKO}/${STOCK_INDEX}?include=top_pools`, "GeckoTerminal", readIndexMarket),
    indexHolders: () => read(`${GECKO}/${STOCK_INDEX}/info`, "GeckoTerminal", readIndexHolders),
    token: () => read(`https://api.dexscreener.com/tokens/v1/base/${STAQ_TOKEN}`, "DexScreener", readTokenMarket),
    autoSave: () => readAutoSave(rpc),
  };
  const entries = await Promise.all(
    Object.entries(sources).map(async ([key, work]) => {
      try {
        return [key, { at: now, data: await work(), error: null }];
      } catch (error) {
        const kept = previous?.[key];
        return [key, { at: kept?.at ?? null, data: kept?.data ?? null, error: String(error.message || error).slice(0, 200) }];
      }
    }),
  );
  return Object.fromEntries(entries);
}
