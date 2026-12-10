import { strict as assert } from "node:assert";
import { test } from "node:test";
import { BUILDER_CODE_SUFFIX, isSkip } from "@staq/core";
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
    minGasBufferWei: 2_000_000_000_000_000n,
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

function serviceForActivation(nativeBalance: bigint, code: `0x${string}` = "0x", usdcBalance = 200_000n) {
  return new ReserveService({
    adapter: {
      chainId: 8453,
      hub: "0x85329369F9be75d43878495Ff033EA16ba2fb55C",
      client: { getCode: async () => code, readContract: async () => 0n },
      balances: async () =>
        new Map([
          [USDC, usdcBalance],
          ["0x0000000000000000000000000000000000000000", nativeBalance],
        ]),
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
    minGasBufferWei: 2_000_000_000_000_000n,
    yieldTrigger: { kind: "threshold", minIdleUsdMicros: 100_000n },
  });
}

test("activation is approve then allocate, whatever ETH the wallet holds", async () => {
  for (const native of [0n, 400_000_000_000_000n, 10_000_000_000_000_000n]) {
    const result = await serviceForActivation(native).prepareActivation({
      wallet: WALLET,
      token: USDC,
    });

    assert.ok(!isSkip(result));
    assert.equal(result.steps.length, 2);
    assert.equal(result.steps[0]!.to, USDC, "first step approves the token");
    assert.equal(result.steps[1]!.to, "0x85329369F9be75d43878495Ff033EA16ba2fb55C");
    // The allowance is one base unit. An activation has no business holding
    // an allowance larger than it needs, least of all an unlimited one.
    assert.match(result.steps[0]!.data, /0{63}1$/);
    assert.ok(result.steps[1]!.data.endsWith(BUILDER_CODE_SUFFIX), "the allocate carries the builder code");
  }
});

test("no instruction ever asks the agent to send value", async () => {
  // `value` has no agreed unit across agent runtimes: a runtime reading "1"
  // as ether rather than wei would move a whole ETH. Every instruction this
  // service emits is "0", and that is worth a test rather than a convention.
  const result = await serviceForActivation(10_000_000_000_000_000n).prepareActivation({
    wallet: WALLET,
    token: USDC,
  });

  assert.ok(!isSkip(result));
  for (const step of result.steps) assert.equal(step.value, "0");
});

test("activation states the amount as a number, not a unit", async () => {
  // An agent relays these descriptions to the user. "One base unit" means
  // nothing to them, and "1 USDC" would be a million times too much.
  const result = await serviceForActivation(10_000_000_000_000_000n).prepareActivation({
    wallet: WALLET,
    token: USDC,
  });

  assert.ok(!isSkip(result));
  for (const step of result.steps) {
    assert.match(step.description, /0\.000001 USDC/);
    assert.doesNotMatch(step.description, /base unit/);
  }
});

test("activation without any of the token says so plainly instead of handing over steps that revert", async () => {
  const result = await serviceForActivation(10_000_000_000_000_000n, "0x", 0n).prepareActivation({
    wallet: WALLET,
    token: USDC,
  });

  assert.ok(isSkip(result));
  assert.equal(result.reason, "insufficient_balance");
  assert.match(result.detail ?? "", /0\.000001 USDC/);
  assert.match(result.detail ?? "", /even \$0\.01/);
});

test("one base unit of the token is enough to set up, whatever ETH the wallet holds", async () => {
  for (const native of [0n, 1_000_000_000_000n]) {
    const result = await serviceForActivation(native, "0x", 1n).prepareActivation({ wallet: WALLET, token: USDC });
    assert.ok(!isSkip(result), `expected steps with ${native} wei, got ${JSON.stringify(result)}`);
  }
});

test("activation is refused once the reserve is deployed", async () => {
  const result = await serviceForActivation(10_000_000_000_000_000n, "0x6080604052").prepareActivation(
    { wallet: WALLET, token: USDC }
  );

  assert.ok(isSkip(result));
  assert.match(result.detail ?? "", /already deployed/);
});

test("activation works before any rule exists, using the hub's reserveOf", async () => {
  // The skill deploys the reserve before the rule is signed. The database only
  // records a reserve when a rule is stored, so activation must not need one.
  const asked: string[] = [];
  const service = new ReserveService({
    adapter: {
      chainId: 8453,
      hub: "0x85329369F9be75d43878495Ff033EA16ba2fb55C",
      client: { getCode: async () => "0x", readContract: async () => 0n },
      reserveOf: async (wallet: string) => (asked.push(wallet), RESERVE),
      balances: async () => new Map([[USDC, 200_000n]]),
      oracleAt: () => ({ usdValueOf: async () => 200_000n }),
    } as never,
    repos: { findReserve: async () => undefined } as never,
    signers: new ReadOnlySignerFactory(),
    maxPerTxUsdMicros: 1_000_000_000n,
    maxPerDayUsdMicros: 5_000_000_000n,
    minGasBufferWei: 2_000_000_000_000_000n,
    yieldTrigger: { kind: "threshold", minIdleUsdMicros: 100_000n },
  });

  const result = await service.prepareActivation({ wallet: WALLET, token: USDC });

  assert.ok(!isSkip(result), `expected steps, got ${JSON.stringify(result)}`);
  assert.equal(result.reserve, RESERVE);
  assert.deepEqual(asked, [WALLET]);
  assert.equal(result.steps.length, 2);
});

test("activation prefers the stored reserve and does not ask the hub", async () => {
  let hubAsked = false;
  const service = new ReserveService({
    adapter: {
      chainId: 8453,
      hub: "0x85329369F9be75d43878495Ff033EA16ba2fb55C",
      client: { getCode: async () => "0x", readContract: async () => 0n },
      reserveOf: async () => ((hubAsked = true), RESERVE),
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
    minGasBufferWei: 2_000_000_000_000_000n,
    yieldTrigger: { kind: "threshold", minIdleUsdMicros: 100_000n },
  });

  const result = await service.prepareActivation({ wallet: WALLET, token: USDC });
  assert.ok(!isSkip(result));
  assert.equal(hubAsked, false);
});
