import { strict as assert } from "node:assert";
import { test } from "node:test";
import { selectAsset, type AssetCandidate, type AssetSpec } from "./assets.ts";
import type { Skip } from "./result.ts";

const USDC: AssetSpec = {
  symbol: "USDC",
  address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  decimals: 6,
  isStable: true,
  isNative: false,
};
const WETH: AssetSpec = {
  symbol: "WETH",
  address: "0x4200000000000000000000000000000000000006",
  decimals: 18,
  isStable: false,
  isNative: false,
};
const ETH: AssetSpec = {
  symbol: "ETH",
  address: "0x0000000000000000000000000000000000000000",
  decimals: 18,
  isStable: false,
  isNative: true,
};

const GAS_BUFFER = 10_000_000_000_000_000n; // 0.01 ETH

test("the first asset covering the full amount wins", () => {
  const candidates: AssetCandidate[] = [
    { asset: USDC, balance: 50_000_000n, required: 20_000_000n },
    { asset: WETH, balance: 10n ** 18n, required: 6_666_666_666_666_666n },
  ];
  const selected = selectAsset(candidates, GAS_BUFFER);
  assert.equal("asset" in selected && selected.asset.symbol, "USDC");
});

test("an asset that only partially covers the amount is skipped, never split", () => {
  const candidates: AssetCandidate[] = [
    { asset: USDC, balance: 19_999_999n, required: 20_000_000n },
    { asset: WETH, balance: 10n ** 18n, required: 6_666_666_666_666_666n },
  ];
  const selected = selectAsset(candidates, GAS_BUFFER);
  assert.equal("asset" in selected && selected.asset.symbol, "WETH");
});

test("native currency must leave the gas buffer behind", () => {
  const required = 5_000_000_000_000_000n; // 0.005 ETH
  const candidates: AssetCandidate[] = [
    // Enough for the save, but not for the save plus the buffer.
    { asset: ETH, balance: required + GAS_BUFFER - 1n, required },
  ];
  assert.equal((selectAsset(candidates, GAS_BUFFER) as Skip).reason, "insufficient_balance");

  const withBuffer: AssetCandidate[] = [
    { asset: ETH, balance: required + GAS_BUFFER, required },
  ];
  const selected = selectAsset(withBuffer, GAS_BUFFER);
  assert.equal("amount" in selected && selected.amount, required);
});

test("no asset covering the amount is a skip, never a queued debt", () => {
  const candidates: AssetCandidate[] = [
    { asset: USDC, balance: 1n, required: 20_000_000n },
    { asset: ETH, balance: 0n, required: 6_666_666_666_666_666n },
  ];
  assert.equal((selectAsset(candidates, GAS_BUFFER) as Skip).reason, "insufficient_balance");
});

test("an unpriceable candidate with no required amount is passed over", () => {
  const candidates: AssetCandidate[] = [
    { asset: WETH, balance: 10n ** 18n, required: 0n },
    { asset: USDC, balance: 50_000_000n, required: 20_000_000n },
  ];
  const selected = selectAsset(candidates, GAS_BUFFER);
  assert.equal("asset" in selected && selected.asset.symbol, "USDC");
});

test("an empty candidate list is a skip", () => {
  assert.equal((selectAsset([], GAS_BUFFER) as Skip).reason, "insufficient_balance");
});
