import { createPublicClient, http, type Address } from "viem";
import { base } from "viem/chains";
import { BPS_DENOMINATOR, isSkip, MAX_INDEX_BUY_NAV_DISCOUNT_BPS, meetsIndexNavFloor } from "@staq/core";
import { readIndexBuyTerms, readIndexNav } from "./bankrIndex.ts";
import { minimumIndexOut, quoteIndexBuy, readIndexBuyPool } from "./indexRouter.ts";

const RPC = process.env.BASE_RPC_PRIMARY ?? "https://mainnet.base.org";
const INDEX = (process.argv[2] ?? "0x4A2F6e708868d503fd6401c24Dd13Bb44136591f") as Address;
const SPENDS_IN_DOLLARS = (process.argv[3] ?? "5,20,100,500").split(",").map(Number);
const USDC_PER_DOLLAR = 1_000_000;
const NAV_VALUE_SCALE = 10n ** 30n;
const PIPS_PER_BPS = 100n;
const FLOOR_BPS = BPS_DENOMINATOR - MAX_INDEX_BUY_NAV_DISCOUNT_BPS;

const client = createPublicClient({ chain: base, transport: http(RPC, { timeout: 60_000 }) });

const percent = (bps: bigint) => `${(Number(bps) / 100).toFixed(2)}%`;
const worthAtNavBps = (shares: bigint, spend: bigint, navPerShareE18: bigint) =>
  (shares * navPerShareE18 * BPS_DENOMINATOR) / (spend * NAV_VALUE_SCALE);

const [pool, nav, terms, block] = await Promise.all([
  readIndexBuyPool(client, INDEX),
  readIndexNav(client, INDEX),
  readIndexBuyTerms(client, INDEX),
  client.getBlock(),
]);
if (isSkip(pool)) throw new Error(`no buy pool: ${pool.detail}`);
if (isSkip(nav)) throw new Error(`no NAV: ${nav.detail}`);

console.log(`index ${INDEX} at block ${block.number}, ${new Date(Number(block.timestamp) * 1000).toISOString()}`);
if (!isSkip(terms)) {
  const { bankrPips, creatorPips, holderPips } = terms.feeRates;
  console.log(`fee ${percent((bankrPips + creatorPips + holderPips) / PIPS_PER_BPS)}, ${terms.activeTokens} stocks`);
}
if (!nav.complete) {
  console.log("the NAV is incomplete: no buy would be offered or made right now");
  process.exit(1);
}
console.log(`floor: the minimum out must be worth at least ${percent(FLOOR_BPS)} of the spend at the index's NAV`);

let lowest: bigint | undefined;
for (const dollars of SPENDS_IN_DOLLARS) {
  const spend = BigInt(Math.round(dollars * USDC_PER_DOLLAR));
  const quote = await quoteIndexBuy(client, pool, spend);
  if (isSkip(quote)) {
    console.log(`$${dollars}: no quote (${quote.detail})`);
    continue;
  }
  const minimumOut = minimumIndexOut(quote.amountOut);
  const quotedWorth = worthAtNavBps(quote.amountOut, spend, nav.navPerShareE18);
  const minimumWorth = worthAtNavBps(minimumOut, spend, nav.navPerShareE18);
  const verdict = meetsIndexNavFloor(spend, minimumOut, nav.navPerShareE18) ? "passes" : "BELOW THE FLOOR";
  console.log(
    `$${dollars}: the quote is worth ${percent(quotedWorth)} of the spend at NAV, the minimum ${percent(minimumWorth)}: ${verdict}, ${percent(minimumWorth - FLOOR_BPS)} of room`
  );
  if (lowest === undefined || minimumWorth < lowest) lowest = minimumWorth;
}

if (lowest === undefined) process.exit(1);
console.log(`lowest minimum: ${percent(lowest)} of the spend, ${percent(lowest - FLOOR_BPS)} above the floor`);
process.exit(lowest >= FLOOR_BPS ? 0 : 1);
