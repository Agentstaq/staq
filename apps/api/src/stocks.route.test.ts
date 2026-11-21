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
const AAPLC = getAddress("0xb200000000000000000000000000000000000001");
const SALT = "0x01a4ad621911ca1c49dadae9d77ec1fe5fd0eada3671ebad0aa27b75fdaf4e34";

const composition: IndexComposition = {
  index: MAG7,
  complete: true,
  sharePriceUsdMicros: 1_903_056n,
  stocks: [
    {
      token: AAPLC,
      symbol: "AAPLc",
      decimals: 8,
      lifecycle: "active",
      status: "ok",
      held: 5_219_775n,
      weightBps: 2_338,
      targetBps: 2_195,
      valueUsdMicros: 18_220_796n,
    },
  ],
};

const NOT_STAQS = `${MAG7} is not STAQ's index: STAQ's wallet did not launch it: with this salt, STAQ's wallet's index would be 0x20528d3d01160de4f90848022a99d0e280bf8785`;

function appWith(index: Address | undefined, answers: (IndexComposition | Skip)[], staqs: boolean = true) {
  const asked: Address[] = [];
  const checked: Address[] = [];
  const adapter = {
    chainId: 8453,
    staqIndexPool: async (wanted: Address, salt: string | undefined) => {
      checked.push(wanted);
      if (salt !== SALT) return skip("unpriceable", "the STAQ index's launch salt is not set (STAQ_INDEX_SALT)");
      return staqs ? { index: wanted, key: {}, zeroForOne: false } : skip("unpriceable", NOT_STAQS);
    },
    verifyPinnedAddresses: async () => ({ ok: true, problems: [] }),
    indexComposition: async (wanted: Address) => {
      asked.push(wanted);
      return answers.shift() ?? composition;
    },
  } as unknown as BaseAdapter;
  const config = loadConfig({
    DATABASE_URL: "postgres://localhost/staq",
    BASE_RPC_PRIMARY: "https://example.invalid/a",
    BASE_RPC_FALLBACK: "https://example.invalid/b",
    ...(index === undefined ? {} : { STAQ_INDEX_ADDRESS: index, STAQ_INDEX_SALT: SALT }),
  } as NodeJS.ProcessEnv);
  const app = createApp({ config, adapter, repos: {} as Repos, reserveService: {} as ReserveService });
  const stocks = async () => {
    const response = await app.request("/v1/stocks");
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const health = async () => (await (await app.request("/v1/health")).json()) as Record<string, unknown>;
  return { stocks, health, asked, checked };
}

test("the stocks endpoint says what the STAQ index holds, with weights, holdings and the share price", async () => {
  const { stocks, asked } = appWith(MAG7, []);
  const { status, body } = await stocks();
  assert.equal(status, 200);
  assert.deepEqual(asked, [MAG7]);
  assert.deepEqual(body, {
    index: MAG7,
    salt: SALT,
    complete: true,
    sharePriceUsdMicros: "1903056",
    stocks: [
      {
        token: AAPLC,
        symbol: "AAPLc",
        decimals: 8,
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
  const { stocks, asked, checked } = appWith(undefined, []);
  assert.deepEqual(await stocks(), { status: 200, body: { index: null } });
  assert.deepEqual(asked, []);
  assert.deepEqual(checked, []);
});

test("an index that fails the on-chain STAQ check is not shown, and says why", async () => {
  const { stocks, asked, checked } = appWith(MAG7, [], false);
  assert.deepEqual(await stocks(), { status: 503, body: { error: "stocks_unavailable", detail: NOT_STAQS } });
  assert.deepEqual(checked, [MAG7]);
  assert.deepEqual(asked, []);
});

test("health reports the configured index's on-chain check, and a failing one degrades it", async () => {
  const none = await appWith(undefined, []).health();
  assert.equal(none.status, "ok");
  assert.deepEqual(none.stocks, { index: null, ok: true });

  const passing = await appWith(MAG7, []).health();
  assert.equal(passing.status, "ok");
  assert.deepEqual(passing.stocks, { index: MAG7, ok: true });

  const failing = await appWith(MAG7, [], false).health();
  assert.equal(failing.status, "degraded");
  assert.deepEqual(failing.stocks, { index: MAG7, ok: false, problem: NOT_STAQS });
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
