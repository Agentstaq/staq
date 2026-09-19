import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isSkip } from "@staq/core";
import { ReserveService, ReadOnlySignerFactory } from "./service.ts";

/**
 * A reserve that holds funds at an address with no contract.
 *
 * This happened on mainnet: reserve 0x42B2B89e71cA327FBC391b8e51940895eEa09e1e
 * received 200000 USDC by plain transfer, which is how saving works, and the
 * clone was never deployed because only `allocate` deploys it. An `eth_call`
 * of `claim` against it returned `0x`, meaning a real claim would have been
 * mined successfully while moving nothing.
 */
const WALLET = "0xee478415cc7a4576E6E03150223044127Eb4D6B2" as const;
const RESERVE = "0x42B2B89e71cA327FBC391b8e51940895eEa09e1e" as const;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;

function serviceWith(code: `0x${string}`) {
  return new ReserveService({
    adapter: {
      client: {
        getCode: async () => code,
        // A vault is pinned now, so the claim path reads the position first.
        // No shares held, which sends it down the plain-claim branch.
        readContract: async () => 0n,
        multicall: async () => [],
      },
      balances: async () => new Map([[USDC, 200_000n]]),
      oracleAt: () => ({ usdValueOf: async () => 200_000n }),
    } as never,
    repos: {
      findReserve: async () => ({
        wallet: WALLET,
        reserveAddress: RESERVE,
        chainId: 8453,
        custodyModel: "delegated" as const,
      }),
    } as never,
    signers: new ReadOnlySignerFactory(),
    maxPerTxUsdMicros: 1_000_000_000n,
    maxPerDayUsdMicros: 5_000_000_000n,
    yieldTrigger: { kind: "threshold", minIdleUsdMicros: 100_000n },
  });
}

test("a claim on an undeployed reserve is refused, not silently no-opped", async () => {
  const result = await serviceWith("0x").prepareClaim({ wallet: WALLET, token: USDC });

  assert.ok(isSkip(result), "expected a refusal, got a claim instruction");
  assert.equal(result.reason, "not_deployed");
});

test("a deposit on an undeployed reserve is refused too", async () => {
  // investInVault against an address with no code would also report success
  // having moved nothing, and the operator would have spent gas doing it.
  const result = await serviceWith("0x").depositIdle({ wallet: WALLET, token: USDC });

  assert.ok(isSkip(result));
  assert.equal(result.reason, "not_deployed");
});

test("a deployed reserve is not blocked by the guard", async () => {
  const result = await serviceWith("0x6080604052").prepareClaim({
    wallet: WALLET,
    token: USDC,
  });

  // It may still skip for another reason, but never for this one.
  if (isSkip(result)) assert.notEqual(result.reason, "not_deployed");
});
