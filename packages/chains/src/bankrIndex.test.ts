import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Address } from "viem";
import { minimumIndexBuy, type Skip } from "@staq/core";
import { BANKR_INDEX, TOKENS } from "./addresses.ts";
import { readIndexBuyTerms, type IndexReadClient } from "./bankrIndex.ts";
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
