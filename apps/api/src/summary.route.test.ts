import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Address } from "viem";
import { skip } from "@staq/core";
import type { BaseAdapter, IndexHolding } from "@staq/chains";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import type { Repos } from "./db/repos.ts";
import type { ReserveService } from "./reserve/service.ts";

const WALLET = getAddress("0xee478415cc7a4576E6E03150223044127Eb4D6B2");
const RESERVE = getAddress("0xE03b26B45C42730D11a947784271085F351b6326");
const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const MAG7 = getAddress("0x4A2F6e708868d503fd6401c24Dd13Bb44136591f");
const IDLE_USDC = 4_000_000n;
const IN_THE_VAULT = 10_500_000n;

interface Setup {
  readonly index?: Address;
  readonly waitingForStocks?: bigint;
  readonly holding?: IndexHolding | ReturnType<typeof skip>;
}

async function summaryOf(setup: Setup) {
  const holdingReads: [Address, Address][] = [];
  const repos = {
    findReserve: async () => ({ reserveAddress: RESERVE, custodyModel: "reserve_v2" }),
    recentQuotes: async () => [],
    savedTotals: async () => ({ usdMicros: 0n, sources: new Set<string>() }),
    waitingForStocks: async () => setup.waitingForStocks ?? 0n,
  } as unknown as Repos;
  const adapter = {
    chainId: 8453,
    balances: async () => new Map<Address, bigint>([[USDC, IDLE_USDC]]),
    indexHolding: async (index: Address, holder: Address) => {
      holdingReads.push([index, holder]);
      return setup.holding;
    },
    client: {
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "previewRedeem" ? IN_THE_VAULT : 10_000_000n,
    },
  } as unknown as BaseAdapter;
  const config = loadConfig({
    DATABASE_URL: "postgres://localhost/staq",
    BASE_RPC_PRIMARY: "https://example.invalid/a",
    BASE_RPC_FALLBACK: "https://example.invalid/b",
    ...(setup.index === undefined ? {} : { STAQ_INDEX_ADDRESS: setup.index }),
  } as NodeJS.ProcessEnv);
  const app = createApp({ config, adapter, repos, reserveService: {} as ReserveService });
  const response = await app.request(`/v1/wallets/${WALLET}/summary`);
  assert.equal(response.status, 200);
  return { body: (await response.json()) as Record<string, unknown>, holdingReads };
}

test("the summary splits savings into USDC, stocks and what waits for stocks", async () => {
  const { body, holdingReads } = await summaryOf({
    index: MAG7,
    waitingForStocks: 1_500_000n,
    holding: { shares: 2_606_428_251_444_041_330n, valueUsdMicros: 4_960_180n },
  });
  assert.deepEqual(body.buckets, {
    savingsUsdMicros: "13000000",
    waitingUsdMicros: "1500000",
    stocksUsdMicros: "4960180",
  });
  assert.deepEqual(body.stocks, { index: MAG7, shares: "2606428251444041330", valueUsdMicros: "4960180" });
  assert.deepEqual(holdingReads, [[MAG7, RESERVE]]);
});

test("with no index configured there is nothing in stocks, and no index is read", async () => {
  const { body, holdingReads } = await summaryOf({ waitingForStocks: 2_000_000n });
  assert.deepEqual(body.buckets, { savingsUsdMicros: "12500000", waitingUsdMicros: "2000000", stocksUsdMicros: "0" });
  assert.equal(body.stocks, undefined);
  assert.deepEqual(holdingReads, []);
});

test("stocks the NAV cannot value are reported as shares, never as a guessed figure", async () => {
  const { body } = await summaryOf({ index: MAG7, holding: { shares: 7n } });
  assert.deepEqual(body.buckets, { savingsUsdMicros: "14500000", waitingUsdMicros: "0" });
  assert.deepEqual(body.stocks, { index: MAG7, shares: "7" });

  const unreadable = await summaryOf({ index: MAG7, holding: skip("unpriceable", "the index balance could not be read") });
  assert.deepEqual(unreadable.body.buckets, { savingsUsdMicros: "14500000", waitingUsdMicros: "0" });
  assert.equal(unreadable.body.stocks, undefined);
});

test("what waits for stocks is never shown as more than the USDC the reserve holds", async () => {
  const { body } = await summaryOf({ waitingForStocks: 99_000_000n });
  assert.deepEqual(body.buckets, { savingsUsdMicros: "0", waitingUsdMicros: "14500000", stocksUsdMicros: "0" });
});
