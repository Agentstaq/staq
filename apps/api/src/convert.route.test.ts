import { strict as assert } from "node:assert";
import { test } from "node:test";
import { decodeFunctionData, getAddress, type Address } from "viem";
import { checkRedeemInstruction, skip, type Skip } from "@staq/core";
import { indexVaultRedeemAbi, type BaseAdapter, type IndexHolding, type RedeemedStock } from "@staq/chains";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import type { Repos } from "./db/repos.ts";
import type { ReserveService } from "./reserve/service.ts";

const WALLET = getAddress("0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC");
const MAG7 = getAddress("0x4A2F6e708868d503fd6401c24Dd13Bb44136591f");
const AAPLC = getAddress("0xb200000000000000000000000000000000000001");
const SHARES = 2_612_153_528_784_342_229n;

interface Setup {
  readonly index?: Address;
  readonly holding?: IndexHolding | Skip;
  readonly preview?: RedeemedStock[] | Skip;
}

function appWith(setup: Setup) {
  const adapter = {
    chainId: 8453,
    indexHolding: async (index: Address, holder: Address) => {
      assert.deepEqual([index, holder], [MAG7, WALLET]);
      return setup.holding ?? { shares: SHARES, valueUsdMicros: 4_971_616n };
    },
    previewIndexRedeem: async (index: Address, shares: bigint) => {
      assert.equal(index, MAG7);
      return setup.preview ?? [{ token: AAPLC, amount: shares / 10n ** 13n, symbol: "AAPLc", decimals: 8 }];
    },
  } as unknown as BaseAdapter;
  const config = loadConfig({
    DATABASE_URL: "postgres://localhost/staq",
    BASE_RPC_PRIMARY: "https://example.invalid/a",
    BASE_RPC_FALLBACK: "https://example.invalid/b",
    ...(setup.index === undefined ? {} : { STAQ_INDEX_ADDRESS: setup.index }),
  } as NodeJS.ProcessEnv);
  const app = createApp({ config, adapter, repos: {} as Repos, reserveService: {} as ReserveService });
  return async (body: unknown, wallet: string = WALLET) => {
    const response = await app.request(`/v1/wallets/${wallet}/stocks/convert`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
}

test("converting returns the redeem the skill rebuilds, and what the shares turn into", async () => {
  const convert = appWith({ index: MAG7 });
  const { status, body } = await convert({ shares: String(SHARES) });
  assert.equal(status, 200);
  assert.equal(body.decision, "execute");
  assert.equal(body.shares, String(SHARES));
  assert.deepEqual(body.stocks, [{ token: AAPLC, amount: "261215", symbol: "AAPLc", decimals: 8 }]);

  const instruction = body.instruction as { to: string; data: `0x${string}`; value: string };
  assert.equal(checkRedeemInstruction({ instruction, pinnedIndex: MAG7, wallet: WALLET, shares: SHARES }), undefined);
  assert.deepEqual(decodeFunctionData({ abi: indexVaultRedeemAbi, data: instruction.data }).args, [SHARES, WALLET, [], [], []]);
});

test("with no index there is nothing to convert, and the chain is not asked", async () => {
  const { body } = await appWith({})({ shares: "1" });
  assert.deepEqual(body, { decision: "skip", reason: "no_index", detail: "STAQ has no stock index yet" });
});

test("more shares than the wallet holds are not converted", async () => {
  const { body } = await appWith({ index: MAG7, holding: { shares: 10n } })({ shares: "11" });
  assert.deepEqual(body, { decision: "skip", reason: "insufficient_balance", detail: "the wallet holds 10 shares of the index" });
});

test("a refused preview is passed on with Bankr's reason", async () => {
  const preview = skip("unpriceable", "Locked: the index is in the middle of another operation");
  const { body } = await appWith({ index: MAG7, preview })({ shares: "5" });
  assert.deepEqual(body, { decision: "skip", reason: "unpriceable", detail: preview.detail });
});

test("only a positive whole number of shares, for a real address, is a request", async () => {
  const convert = appWith({ index: MAG7 });
  for (const body of [{ shares: "0" }, { shares: "1.5" }, { shares: "1e18" }, { shares: "-1" }, {}, { shares: "1", to: WALLET }]) {
    assert.equal((await convert(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await convert({ shares: "1" }, "0xnot")).status, 400);
});
