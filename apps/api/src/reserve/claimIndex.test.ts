import { strict as assert } from "node:assert";
import { test } from "node:test";
import { decodeFunctionData, parseAbi, type Address } from "viem";
import { isSkip, skip } from "@staq/core";
import type { IndexHolding } from "@staq/chains";
import { ReserveService, ReadOnlySignerFactory } from "./service.ts";

const WALLET: Address = "0xee478415cc7a4576E6E03150223044127Eb4D6B2";
const RESERVE: Address = "0xE03b26B45C42730D11a947784271085F351b6326";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const MAG7: Address = "0x4A2F6e708868d503fd6401c24Dd13Bb44136591f";
const SHARES = 2_606_428_251_444_041_330n;
const claimAbi = parseAbi(["function claim(address token, uint256 amount)"]);

function service(holding: IndexHolding | ReturnType<typeof skip>, indexAddress: Address | null = MAG7) {
  return new ReserveService({
    adapter: {
      client: { getCode: async () => "0x6080604052", readContract: async () => 0n },
      balances: async () => new Map([[USDC, 200_000n]]),
      indexHolding: async (index: Address, holder: Address) => {
        assert.deepEqual([index, holder], [MAG7, RESERVE]);
        return holding;
      },
    } as never,
    repos: {
      findReserve: async () => ({ wallet: WALLET, reserveAddress: RESERVE, chainId: 8453, custodyModel: "reserve_v2" }),
    } as never,
    signers: new ReadOnlySignerFactory(),
    maxPerTxUsdMicros: 1_000_000_000n,
    maxPerDayUsdMicros: 5_000_000_000n,
    minGasBufferWei: 2_000_000_000_000_000n,
    yieldTrigger: { kind: "threshold", minIdleUsdMicros: 100_000n },
    ...(indexAddress === null ? {} : { indexAddress }),
  });
}

test("a claim of the stock index pays out every share the reserve holds", async () => {
  const instruction = await service({ shares: SHARES }).prepareClaim({ wallet: WALLET, token: MAG7 });
  assert.ok(!isSkip(instruction));
  assert.equal(instruction.to, RESERVE);
  assert.deepEqual(decodeFunctionData({ abi: claimAbi, data: instruction.data }).args, [MAG7, SHARES]);
});

test("a reserve holding none of the index has nothing to claim", async () => {
  const result = await service({ shares: 0n, valueUsdMicros: 0n }).prepareClaim({ wallet: WALLET, token: MAG7 });
  assert.ok(isSkip(result) && result.reason === "dust");
});

test("an index balance that cannot be read is said, not claimed as zero", async () => {
  const result = await service(skip("unpriceable", "the index balance could not be read")).prepareClaim({
    wallet: WALLET,
    token: MAG7,
  });
  assert.ok(isSkip(result) && result.reason === "unpriceable");
});

test("with no index configured, the index is not a token the claim knows", async () => {
  const result = await service({ shares: SHARES }, null).prepareClaim({ wallet: WALLET, token: MAG7 });
  assert.ok(isSkip(result) && result.reason === "dust");
});

test("a USDC claim still reads the reserve's balances", async () => {
  const instruction = await service({ shares: SHARES }).prepareClaim({ wallet: WALLET, token: USDC });
  assert.ok(!isSkip(instruction));
  assert.deepEqual(decodeFunctionData({ abi: claimAbi, data: instruction.data }).args, [USDC, 200_000n]);
});
