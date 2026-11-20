import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isSkip, type Skip } from "./result.ts";
import { indexBuyValueE18, indexMinimumValueE18, minimumIndexBuy, type IndexBuyTerms } from "./indexBuy.ts";

const USDC_PRICE_ON_2026_11_20 = 999_848_230_000_000_000n;

const measuredOnBase = [
  { index: "MAG7", activeTokens: 7, bankrPips: 2000n, creatorPips: 2400n, holderPips: 600n, minimum: 1_758_001n },
  { index: "BNKRMAX", activeTokens: 2, bankrPips: 1000n, creatorPips: 450n, holderPips: 1050n, minimum: 1_001_604n },
  { index: "SPACE", activeTokens: 2, bankrPips: 2000n, creatorPips: 1950n, holderPips: 1050n, minimum: 1_004_118n },
  { index: "HEAT", activeTokens: 2, bankrPips: 4000n, creatorPips: 3000n, holderPips: 3000n, minimum: 1_007_202n },
  { index: "BSTACK", activeTokens: 5, bankrPips: 2000n, creatorPips: 1500n, holderPips: 1500n, minimum: 1_254_581n },
  { index: "B12", activeTokens: 12, bankrPips: 2000n, creatorPips: 450n, holderPips: 2550n, minimum: 3_007_825n },
] as const;

type Measured = (typeof measuredOnBase)[number];

function termsOf(index: Measured, usdcPriceE18 = USDC_PRICE_ON_2026_11_20): IndexBuyTerms {
  const { activeTokens, bankrPips, creatorPips, holderPips } = index;
  return { activeTokens, feeRates: { bankrPips, creatorPips, holderPips }, usdcPriceE18 };
}

test("the minimum is the exact spend each live index accepted on Base", () => {
  for (const index of measuredOnBase) {
    assert.equal(minimumIndexBuy(termsOf(index)), index.minimum, index.index);
  }
});

test("the minimum reaches the index's floor, and one base unit less falls short", () => {
  for (const index of measuredOnBase) {
    const floor = indexMinimumValueE18(index.activeTokens);
    assert.ok(indexBuyValueE18(index.minimum, termsOf(index)) >= floor, index.index);
    assert.ok(indexBuyValueE18(index.minimum - 1n, termsOf(index)) < floor, index.index);
  }
});

test("the holders' share of the fee leaves the minimum unchanged", () => {
  const mag7 = termsOf(measuredOnBase[0]);
  const noHolderShare = { ...mag7, feeRates: { ...mag7.feeRates, holderPips: 0n } };
  const largeHolderShare = { ...mag7, feeRates: { ...mag7.feeRates, holderPips: 50_000n } };
  assert.equal(minimumIndexBuy(noHolderShare), 1_758_001n);
  assert.equal(minimumIndexBuy(largeHolderShare), 1_758_001n);
});

test("baskets of up to four tokens need $1 of value, larger ones $0.25 a token", () => {
  assert.equal(indexMinimumValueE18(1), 1_000_000_000_000_000_000n);
  assert.equal(indexMinimumValueE18(4), 1_000_000_000_000_000_000n);
  assert.equal(indexMinimumValueE18(5), 1_250_000_000_000_000_000n);
  assert.equal(indexMinimumValueE18(12), 3_000_000_000_000_000_000n);
});

test("a dearer dollar lowers the minimum and a cheaper one raises it", () => {
  const heat = measuredOnBase[3];
  const atPar = minimumIndexBuy(termsOf(heat, 1_000_000_000_000_000_000n)) as bigint;
  assert.ok(atPar < heat.minimum);
  assert.ok((minimumIndexBuy(termsOf(heat, 990_000_000_000_000_000n)) as bigint) > heat.minimum);
});

test("with no price, or a fee that takes everything, there is no minimum to reach", () => {
  const mag7 = termsOf(measuredOnBase[0]);
  const noPrice = minimumIndexBuy({ ...mag7, usdcPriceE18: 0n });
  const allFee = minimumIndexBuy({ ...mag7, feeRates: { bankrPips: 600_000n, creatorPips: 400_000n, holderPips: 0n } });
  for (const result of [noPrice, allFee]) {
    assert.equal(isSkip(result), true);
    assert.equal((result as Skip).reason, "unpriceable");
  }
});
