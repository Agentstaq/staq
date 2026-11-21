import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeFunctionResult, getAddress, type Address, type Hex } from "viem";
import { isSkip, type Skip } from "@staq/core";
import { BANKR_INDEX } from "./addresses.ts";
import {
  indexLensCompositionAbi,
  readIndexComposition,
  type IndexComposition,
  type IndexCompositionClient,
} from "./indexComposition.ts";

const fixture = JSON.parse(readFileSync(new URL("./index-composition.fixture.json", import.meta.url), "utf8"));
const MAG7: Address = getAddress(fixture.index);
const NVDAC: Address = "0xb200000000000000000000000000000000000001";
const AAPLC: Address = "0xb200000000000000000000000000000000000002";
const NAV_PER_SHARE = 1_903_056_762_369_517_593n;
const NO_VENUE: Hex = `0x${"00".repeat(32)}`;

function view(token: Address, overrides: Record<string, unknown> = {}) {
  return {
    token,
    lifecycle: 1,
    held: 5_219_775n,
    claims: 0n,
    targetBps: 2_195,
    priceOk: true,
    priceUsdE18: 0n,
    mode: 3,
    observedAt: 0n,
    valueUsdE18: 18_220_796n * 10n ** 12n,
    weightBps: 2_338,
    status: 0,
    stableVenue: NO_VENUE,
    wethVenue: NO_VENUE,
    ...overrides,
  };
}

interface Read {
  readonly address: Address;
  readonly functionName: string;
}

function chain(answers: { composition?: () => unknown; nav?: () => unknown; label?: (read: Read) => unknown }) {
  const readContract = async (read: Read) => {
    if (read.functionName === "composition") return (answers.composition ?? (() => [view(NVDAC)]))();
    if (read.functionName === "navUsdE18") return (answers.nav ?? (() => [1n, 1n, NAV_PER_SHARE, true]))();
    throw new Error(`unexpected read: ${read.functionName}`);
  };
  const label = answers.label ?? ((read: Read) => (read.functionName === "symbol" ? "NVDAc" : 18));
  const multicall = async ({ contracts }: { contracts: readonly Read[] }) =>
    contracts.map((read) => {
      try {
        return { status: "success", result: label(read) };
      } catch (error) {
        return { status: "failure", error };
      }
    });
  return { readContract, multicall } as unknown as IndexCompositionClient;
}

test("the lens's real answer for MAG7 decodes as seven active, priced stocks with weights that add up", () => {
  const views = decodeFunctionResult({
    abi: indexLensCompositionAbi,
    functionName: "composition",
    data: fixture.compositionReturnData,
  });
  assert.equal(fixture.lens, BANKR_INDEX.lens);
  assert.equal(views.length, 7);
  assert.ok(views.every((stock) => stock.lifecycle === 1 && stock.status === 0 && stock.priceOk && stock.held > 0n));
  const totalWeight = views.reduce((sum, stock) => sum + stock.weightBps, 0);
  assert.ok(totalWeight >= 9_990 && totalWeight <= 10_000, `weights add to ${totalWeight}`);
});

test("each stock carries its label, weights, holding and value, and the share price comes from the NAV", async () => {
  const composition = (await readIndexComposition(chain({}), MAG7)) as IndexComposition;
  assert.deepEqual(composition, {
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
  });
});

test("a stock the lens cannot price has no value, and one leaving the index or paused says so", async () => {
  const composition = (await readIndexComposition(
    chain({
      composition: () => [view(NVDAC, { priceOk: false, status: 4 }), view(AAPLC, { lifecycle: 2, status: 9 })],
      label: () => {
        throw new Error("no label");
      },
    }),
    MAG7
  )) as IndexComposition;
  const [unpriced, leaving] = composition.stocks;
  assert.equal(unpriced!.valueUsdMicros, undefined);
  assert.equal(unpriced!.status, "oracle_paused");
  assert.equal(unpriced!.symbol, undefined);
  assert.equal(leaving!.lifecycle, "legacy");
  assert.equal(leaving!.status, "unknown");
});

test("with an incomplete or unreadable NAV there is no share price, never an estimate", async () => {
  for (const nav of [() => [1n, 1n, NAV_PER_SHARE, false], () => { throw new Error("rpc down"); }]) {
    const composition = (await readIndexComposition(chain({ nav }), MAG7)) as IndexComposition;
    assert.equal(composition.complete, false);
    assert.equal(composition.sharePriceUsdMicros, undefined);
    assert.equal(composition.stocks.length, 1);
  }
});

test("an address the lens does not know, or a failed read, is a skip", async () => {
  const unknown = (await readIndexComposition(chain({ composition: () => [] }), MAG7)) as Skip;
  assert.equal(unknown.detail, "Bankr's lens does not know this index");
  const failed = await readIndexComposition(chain({ composition: () => { throw new Error("rpc down"); } }), MAG7);
  assert.equal(isSkip(failed), true);
});
