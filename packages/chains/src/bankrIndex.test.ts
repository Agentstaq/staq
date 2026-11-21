import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Address } from "viem";
import { isSkip, minimumIndexBuy, type Skip } from "@staq/core";
import { BANKR_INDEX, TOKENS } from "./addresses.ts";
import { readIndexBuyTerms, readIndexHolding, readIndexNav, type IndexReadClient } from "./bankrIndex.ts";
import { BaseAdapter } from "./index.ts";

const MAG7: Address = "0x4A2F6e708868d503fd6401c24Dd13Bb44136591f";
const USDC_PRICE_ON_2026_11_20 = 999_848_230_000_000_000n;
const sevenComponents = Array.from({ length: 7 }, (_, i) => `0x${String(i + 1).repeat(40)}` as Address);

interface ChainState {
  readonly components: readonly Address[];
  readonly rates: { bankrPips: number; creatorPips: number; holderPips: number };
  readonly usdcPriceE18: bigint;
}

const mag7OnBase: ChainState = {
  components: sevenComponents,
  rates: { bankrPips: 2000, creatorPips: 2400, holderPips: 600 },
  usdcPriceE18: USDC_PRICE_ON_2026_11_20,
};

interface Read {
  readonly address: Address;
  readonly functionName: string;
  readonly args?: readonly unknown[];
}

function chain(state: ChainState | "unreadable") {
  const reads: Read[] = [];
  const readContract = async ({ address, functionName, args }: Read) => {
    reads.push(args === undefined ? { address, functionName } : { address, functionName, args });
    if (state === "unreadable") throw new Error("execution reverted");
    if (functionName === "components") return state.components;
    if (functionName === "feeRatesOf") return state.rates;
    if (functionName === "price") return [state.usdcPriceE18, 0, 1_795_179_656n];
    throw new Error(`unexpected read: ${functionName}`);
  };
  return { readContract, reads };
}

test("the adapter reads an index's terms from its vault, Bankr's hook and Bankr's USDC price", async () => {
  const { readContract, reads } = chain(mag7OnBase);
  const adapter = new BaseAdapter({ rpcUrls: ["http://127.0.0.1:1"], staqAddresses: [] });
  Object.assign(adapter.client, { readContract });

  const terms = await adapter.indexBuyTerms(MAG7);

  assert.deepEqual(terms, {
    activeTokens: 7,
    feeRates: { bankrPips: 2000n, creatorPips: 2400n, holderPips: 600n },
    usdcPriceE18: USDC_PRICE_ON_2026_11_20,
  });
  assert.deepEqual(
    [...reads].sort((a, b) => a.functionName.localeCompare(b.functionName)),
    [
      { address: MAG7, functionName: "components" },
      { address: BANKR_INDEX.hook, functionName: "feeRatesOf", args: [MAG7] },
      { address: BANKR_INDEX.priceModule, functionName: "price", args: [TOKENS.USDC.address] },
    ]
  );
});

test("terms read from the chain give the minimum MAG7 accepted on Base", async () => {
  const terms = await readIndexBuyTerms(chain(mag7OnBase) as unknown as IndexReadClient, MAG7);
  assert.equal(minimumIndexBuy(terms as Exclude<typeof terms, Skip>), 1_758_001n);
});

test("an address that is not a Bankr index has no terms", async () => {
  const terms = await readIndexBuyTerms(chain("unreadable") as unknown as IndexReadClient, MAG7);
  assert.equal((terms as Skip).kind, "skip");
  assert.equal((terms as Skip).reason, "unpriceable");
});

test("an index with no active components has no terms", async () => {
  const empty = chain({ ...mag7OnBase, components: [] }) as unknown as IndexReadClient;
  const terms = await readIndexBuyTerms(empty, MAG7);
  assert.equal((terms as Skip).reason, "unpriceable");
});

const RESERVE: Address = "0x3333333333333333333333333333333333333333";
const SHARES_BOUGHT_FOR_5_USDC = 2_606_428_251_444_041_330n;
const MAG7_NAV_PER_SHARE_ON_2026_11_21 = 1_903_056_762_369_517_593n;

function holdingChain(shares: bigint, nav: "complete" | "incomplete" | "unreadable") {
  const reads: string[] = [];
  const readContract = async ({ address, functionName, args }: Read) => {
    reads.push(`${address}.${functionName}`);
    if (functionName === "balanceOf") {
      assert.deepEqual(args, [RESERVE]);
      return shares;
    }
    if (functionName === "navUsdE18") {
      assert.deepEqual(args, [MAG7]);
      if (nav === "unreadable") throw new Error("execution reverted");
      return [76_776_072_506_644_791_073n, 40_343_553_605_332_313_386n, MAG7_NAV_PER_SHARE_ON_2026_11_21, nav === "complete"];
    }
    throw new Error(`unexpected read: ${functionName}`);
  };
  return { client: { readContract } as unknown as IndexReadClient, reads };
}

test("the index in a reserve is valued at Bankr's own NAV per share", async () => {
  const { client, reads } = holdingChain(SHARES_BOUGHT_FOR_5_USDC, "complete");
  assert.deepEqual(await readIndexHolding(client, MAG7, RESERVE), {
    shares: SHARES_BOUGHT_FOR_5_USDC,
    valueUsdMicros: 4_960_180n,
  });
  assert.deepEqual(reads, [`${MAG7}.balanceOf`, `${BANKR_INDEX.lens}.navUsdE18`]);
});

test("an incomplete or unreadable NAV leaves the shares unvalued rather than guessed", async () => {
  for (const nav of ["incomplete", "unreadable"] as const) {
    assert.deepEqual(await readIndexHolding(holdingChain(7n, nav).client, MAG7, RESERVE), { shares: 7n }, nav);
  }
});

test("a reserve holding none of the index is worth nothing, without asking for the NAV", async () => {
  const { client, reads } = holdingChain(0n, "unreadable");
  assert.deepEqual(await readIndexHolding(client, MAG7, RESERVE), { shares: 0n, valueUsdMicros: 0n });
  assert.equal(reads.length, 1);
});

test("an unreadable index balance is a skip", async () => {
  const client = { readContract: async () => { throw new Error("no code"); } } as unknown as IndexReadClient;
  assert.equal(((await readIndexHolding(client, MAG7, RESERVE)) as Skip).reason, "unpriceable");
});

test("the index's NAV is read from Bankr's lens, complete or not, and an unreadable one is a skip", async () => {
  const navOf = (answer: () => unknown) =>
    readIndexNav({ readContract: async () => answer() } as unknown as IndexReadClient, MAG7);
  assert.deepEqual(await navOf(() => [1n, 2n, 1_903_056_762_369_517_593n, true]), {
    navPerShareE18: 1_903_056_762_369_517_593n,
    complete: true,
  });
  assert.deepEqual(await navOf(() => [1n, 2n, 3n, false]), { navPerShareE18: 3n, complete: false });
  const unreadable = await navOf(() => {
    throw new Error("rpc down");
  });
  assert.equal(isSkip(unreadable), true);
});

