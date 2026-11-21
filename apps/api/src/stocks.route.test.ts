import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Address } from "viem";
import { skip, type Skip } from "@staq/core";
import type { BaseAdapter, IndexComposition } from "@staq/chains";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import type { Repos } from "./db/repos.ts";
import type { ReserveService } from "./reserve/service.ts";

const MAG7 = getAddress("0x4A2F6e708868d503fd6401c24Dd13Bb44136591f");
const NVDAC = getAddress("0xb200000000000000000000000000000000000001");

const composition: IndexComposition = {
  index: MAG7,
  complete: true,
  sharePriceUsdMicros: 1_903_056n,
  stocks: [
    {
      token: NVDAC,
      symbol: "NVDAc",
      decimals: 18,
      lifecycle: "active",
      status: "ok",
      held: 5_219_775n,
      weightBps: 2_338,
      targetBps: 2_195,
      valueUsdMicros: 18_220_796n,
    },
  ],
};

function appWith(index: Address | undefined, answers: (IndexComposition | Skip)[]) {
  const asked: Address[] = [];
  const adapter = {
    chainId: 8453,
    indexComposition: async (wanted: Address) => {
      asked.push(wanted);
      return answers.shift() ?? composition;
    },
  } as unknown as BaseAdapter;
  const config = loadConfig({
    DATABASE_URL: "postgres://localhost/staq",
    BASE_RPC_PRIMARY: "https://example.invalid/a",
    BASE_RPC_FALLBACK: "https://example.invalid/b",
    ...(index === undefined ? {} : { STAQ_INDEX_ADDRESS: index }),
  } as NodeJS.ProcessEnv);
  const app = createApp({ config, adapter, repos: {} as Repos, reserveService: {} as ReserveService });
  const stocks = async () => {
    const response = await app.request("/v1/stocks");
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { stocks, asked };
}

test("the stocks endpoint says what the STAQ index holds, with weights, holdings and the share price", async () => {
  const { stocks, asked } = appWith(MAG7, []);
  const { status, body } = await stocks();
  assert.equal(status, 200);
  assert.deepEqual(asked, [MAG7]);
  assert.deepEqual(body, {
    index: MAG7,
    complete: true,
    sharePriceUsdMicros: "1903056",
    stocks: [
      {
        token: NVDAC,
        symbol: "NVDAc",
        decimals: 18,
        lifecycle: "active",
        status: "ok",
        held: "5219775",
        weightBps: 2338,
        targetBps: 2195,
        valueUsdMicros: "18220796",
      },
    ],
  });
});

test("with no index there is nothing to show, and the chain is not asked", async () => {
  const { stocks, asked } = appWith(undefined, []);
  assert.deepEqual(await stocks(), { status: 200, body: { index: null } });
  assert.deepEqual(asked, []);
});

test("a repeated request within the window is answered without reading the chain again", async () => {
  const { stocks, asked } = appWith(MAG7, []);
  const first = await stocks();
  const second = await stocks();
  assert.deepEqual(second, first);
  assert.equal(asked.length, 1);
});

test("an index that cannot be read is unavailable, and the failure is not kept", async () => {
  const { stocks, asked } = appWith(MAG7, [skip("unpriceable", "the index's composition could not be read")]);
  assert.deepEqual(await stocks(), {
    status: 503,
    body: { error: "stocks_unavailable", detail: "the index's composition could not be read" },
  });
  assert.equal((await stocks()).status, 200);
  assert.equal(asked.length, 2);
});
