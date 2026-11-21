import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeFunctionResult, getAddress, type Address, type Hex } from "viem";
import { isSkip, type Skip } from "@staq/core";
import { BANKR_INDEX, STAQ_INDEX_LAUNCHER, TOKENS } from "./addresses.ts";
import { BaseAdapter } from "./index.ts";
import type { IndexBuyPool } from "./indexRouter.ts";
import {
  bankrIndexFactoryAbi,
  bankrIndexPoolsAbi,
  readIndexReading,
  readStaqIndexPool,
  type StaqIndexClient,
} from "./staqIndex.ts";

const fixture = JSON.parse(readFileSync(new URL("./staq-index-check.fixture.json", import.meta.url), "utf8"));
const MAG7: Address = getAddress(fixture.index);
const MAG7_LAUNCHER: Address = getAddress(fixture.launcher);
const MAG7_SALT: Hex = fixture.salt;

const realIsVault = decodeFunctionResult({ abi: bankrIndexFactoryAbi, functionName: "isVault", data: fixture.isVaultReturnData });
const launchedByMag7Launcher = decodeFunctionResult({
  abi: bankrIndexFactoryAbi,
  functionName: "predictVault",
  data: fixture.predictVaultFromLauncherReturnData,
});
const launchedByStaq = decodeFunctionResult({
  abi: bankrIndexFactoryAbi,
  functionName: "predictVault",
  data: fixture.predictVaultFromStaqReturnData,
});
const realPools = decodeFunctionResult({ abi: bankrIndexPoolsAbi, functionName: "poolsOf", data: fixture.poolsOfReturnData });

interface Call {
  readonly address: Address;
  readonly functionName: string;
  readonly args: readonly unknown[];
}

type Answer = { status: "success"; result: unknown } | { status: "failure"; error: Error };

function chain(answer: (call: Call) => Answer) {
  const requests: Call[][] = [];
  const client = {
    multicall: async ({ contracts }: { contracts: Call[] }) => {
      requests.push(contracts);
      return contracts.map(answer);
    },
  } as unknown as StaqIndexClient;
  return { client, requests };
}

function mag7(overrides: { staqLaunchedIt?: boolean; isVault?: boolean; fail?: string } = {}) {
  return chain((call) => {
    if (call.functionName === overrides.fail) return { status: "failure", error: new Error("reverted") };
    if (call.functionName === "isVault") return { status: "success", result: overrides.isVault ?? realIsVault };
    if (call.functionName === "predictVault") {
      const [launcher] = call.args as [Address];
      const real = launcher === STAQ_INDEX_LAUNCHER ? launchedByStaq : launchedByMag7Launcher;
      return { status: "success", result: overrides.staqLaunchedIt ? MAG7 : real };
    }
    return { status: "success", result: realPools };
  });
}

test("the chain's real answers: MAG7 is a Bankr index its own launcher made, and STAQ's wallet did not", async () => {
  assert.equal(fixture.factory, BANKR_INDEX.factory);
  assert.equal(fixture.hook, BANKR_INDEX.hook);
  assert.equal(realIsVault, true);
  assert.equal(launchedByMag7Launcher, MAG7);
  assert.notEqual(launchedByStaq, MAG7);
  assert.deepEqual(realPools[0], { currency0: MAG7, currency1: TOKENS.USDC.address, fee: 0, tickSpacing: 1, hooks: BANKR_INDEX.hook });

  const { client, requests } = mag7();
  const reading = await readIndexReading(client, MAG7, MAG7_SALT);
  assert.deepEqual(reading, {
    index: MAG7,
    isBankrIndex: true,
    launcher: STAQ_INDEX_LAUNCHER,
    launchedAt: launchedByStaq,
    stablePool: realPools[0],
  });
  assert.deepEqual(
    requests[0]!.map((call) => [call.address, call.functionName, call.args]),
    [
      [BANKR_INDEX.factory, "isVault", [MAG7]],
      [BANKR_INDEX.factory, "predictVault", [STAQ_INDEX_LAUNCHER, MAG7_SALT]],
      [BANKR_INDEX.hook, "poolsOf", [MAG7]],
    ]
  );

  const pool = (await readStaqIndexPool(client, MAG7, MAG7_SALT)) as Skip;
  assert.equal(
    pool.detail,
    `${MAG7} is not STAQ's index: STAQ's wallet did not launch it: with this salt, STAQ's wallet's index would be ${launchedByStaq.toLowerCase()}`
  );
});

test("the same reading made for MAG7's own launcher proves that launcher made it", async () => {
  const reading = await readIndexReading(mag7().client, MAG7, MAG7_SALT, MAG7_LAUNCHER);
  assert.ok(!isSkip(reading) && reading.launchedAt === MAG7);
});

test("an index STAQ's wallet launched gives its USDC pool, read from Bankr's hook", async () => {
  const pool = (await readStaqIndexPool(mag7({ staqLaunchedIt: true }).client, MAG7, MAG7_SALT)) as IndexBuyPool;
  assert.deepEqual(pool, { index: MAG7, key: realPools[0], zeroForOne: false });
});

test("an address Bankr's factory does not know is not STAQ's index, wherever STAQ's wallet would launch", async () => {
  const result = (await readStaqIndexPool(mag7({ isVault: false, staqLaunchedIt: true }).client, MAG7, MAG7_SALT)) as Skip;
  assert.equal(result.detail, `${MAG7} is not STAQ's index: Bankr's index factory does not know it`);
});

test("with no launch salt set, nothing is read and the index is not STAQ's", async () => {
  const { client, requests } = mag7({ staqLaunchedIt: true });
  const result = (await readStaqIndexPool(client, MAG7, undefined)) as Skip;
  assert.equal(result.detail, "the STAQ index's launch salt is not set (STAQ_INDEX_SALT)");
  assert.equal(requests.length, 0);
});

test("a read that fails, or a multicall that fails, is a skip and never a pass", async () => {
  for (const fail of ["isVault", "predictVault", "poolsOf"]) {
    assert.equal(isSkip(await readStaqIndexPool(mag7({ staqLaunchedIt: true, fail }).client, MAG7, MAG7_SALT)), true, fail);
  }
  const down = {
    multicall: async () => {
      throw new Error("rpc down");
    },
  } as unknown as StaqIndexClient;
  assert.equal(isSkip(await readStaqIndexPool(down, MAG7, MAG7_SALT)), true);
});

test("the adapter checks once: a pass is kept for good, and a failure is asked again", async () => {
  const adapter = new BaseAdapter({ rpcUrls: ["http://127.0.0.1:1"], staqAddresses: [] });
  let asked = 0;
  let staqLaunchedIt = false;
  (adapter.client as unknown as { multicall: unknown }).multicall = async (request: { contracts: Call[] }) => {
    asked += 1;
    return mag7({ staqLaunchedIt }).client.multicall(request as never);
  };
  assert.equal(isSkip(await adapter.staqIndexPool(MAG7, MAG7_SALT)), true);
  assert.equal(isSkip(await adapter.staqIndexPool(MAG7, MAG7_SALT)), true);
  assert.equal(asked, 2);
  staqLaunchedIt = true;
  for (let again = 0; again < 5; again += 1) assert.equal(isSkip(await adapter.staqIndexPool(MAG7, MAG7_SALT)), false);
  assert.equal(asked, 3);
  assert.equal(isSkip(await adapter.staqIndexPool(MAG7, undefined)), true);
  assert.equal(asked, 3);
});
