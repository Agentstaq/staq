import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { encodeFunctionData, getAddress, maxUint256, type Address, type Log } from "viem";
import { encodeIndexClaimCall, encodeIndexRedeemCall, type Skip } from "@staq/core";
import { BANKR_INDEX } from "./addresses.ts";
import {
  encodeIndexRedeem,
  indexVaultRedeemAbi,
  previewIndexRedeem,
  readRedeemOutcome,
  type IndexRedeemClient,
} from "./indexRedeem.ts";

const fixture = JSON.parse(readFileSync(new URL("./index-redeem.fixture.json", import.meta.url), "utf8"));
const MAG7: Address = getAddress(fixture.index);
const WALLET: Address = getAddress(fixture.wallet);
const STRANGER: Address = "0x00000000000000000000000000000000deadbeef";
const AAPLC: Address = "0xb200000000000000000000000000000000000001";
const NVDAC: Address = "0xb200000000000000000000000000000000000002";

const forkLogs = fixture.logs.map((log: Record<string, unknown>) => ({
  ...log,
  blockNumber: BigInt(log.blockNumber as string),
})) as Log[];

interface Read {
  readonly address: Address;
  readonly functionName: string;
  readonly args?: readonly unknown[];
}

function previewChain(answer: (read: Read) => unknown) {
  const reads: Read[] = [];
  const readContract = async (read: Read) => {
    reads.push(read);
    return answer(read);
  };
  const multicall = async ({ contracts }: { contracts: readonly Read[] }) =>
    Promise.all(
      contracts.map(async (read) => {
        try {
          return { status: "success", result: await answer(read) };
        } catch (error) {
          return { status: "failure", error };
        }
      })
    );
  return { client: { readContract, multicall } as unknown as IndexRedeemClient, reads };
}

function revertedAs(errorName: string): never {
  throw Object.assign(new Error("execution reverted"), {
    cause: Object.assign(new Error("reverted"), { data: { errorName } }),
  });
}

test("the redeem the skill rebuilds by hand is the call viem builds, with every list empty", () => {
  for (const shares of [1n, 2_612_153_528_784_342_229n, 10n ** 30n]) {
    for (const recipient of [WALLET, STRANGER]) {
      const call = encodeIndexRedeem(MAG7, shares, recipient);
      assert.equal(call.to, MAG7);
      assert.equal(call.value, 0n);
      assert.equal(encodeIndexRedeemCall(shares, recipient), call.data.toLowerCase());
    }
  }
});

test("the claim of a deferred stock the skill rebuilds is the call viem builds", () => {
  const viaViem = encodeFunctionData({ abi: indexVaultRedeemAbi, functionName: "claim", args: [AAPLC, WALLET] });
  assert.equal(encodeIndexClaimCall(AAPLC, WALLET), viaViem.toLowerCase());
});

test("a preview lists each stock with its symbol and decimals, read through Bankr's lens", async () => {
  const { client, reads } = previewChain((read) => {
    if (read.functionName === "previewRedeem") return [[AAPLC, NVDAC], [337_981n, 681_060n]];
    if (read.functionName === "symbol") return read.address === AAPLC ? "AAPLc" : "NVDAc";
    if (read.functionName === "decimals") return 8;
    throw new Error(`unexpected read: ${read.functionName}`);
  });
  assert.deepEqual(await previewIndexRedeem(client, MAG7, 5n), [
    { token: AAPLC, amount: 337_981n, symbol: "AAPLc", decimals: 8 },
    { token: NVDAC, amount: 681_060n, symbol: "NVDAc", decimals: 8 },
  ]);
  assert.equal(reads[0]!.address, BANKR_INDEX.lens);
  assert.deepEqual(reads[0]!.args, [MAG7, 5n]);
});

test("a stock whose symbol cannot be read is still listed, without one", async () => {
  const { client } = previewChain((read) => {
    if (read.functionName === "previewRedeem") return [[AAPLC], [1n]];
    throw new Error("no symbol");
  });
  assert.deepEqual(await previewIndexRedeem(client, MAG7, 5n), [{ token: AAPLC, amount: 1n }]);
});

test("a stock the index cannot read makes the redeem fail, so the preview says so", async () => {
  const { client } = previewChain((read) => {
    if (read.functionName === "previewRedeem") return [[AAPLC, NVDAC], [1n, maxUint256]];
    return "X";
  });
  const result = (await previewIndexRedeem(client, MAG7, 5n)) as Skip;
  assert.equal(result.reason, "unpriceable");
  assert.match(result.detail ?? "", new RegExp(NVDAC));
});

test("a refused preview names Bankr's reason", async () => {
  const locked = (await previewIndexRedeem(previewChain(() => revertedAs("Locked")).client, MAG7, 5n)) as Skip;
  assert.equal(locked.detail, "Locked: the index is in the middle of another operation");
  const unknown = (await previewIndexRedeem(previewChain(() => { throw new Error("rpc down"); }).client, MAG7, 5n)) as Skip;
  assert.equal(unknown.detail, "the redeem could not be previewed");
});

test("the real redeem on a fork of Base reads back as seven stocks paid in full", () => {
  const outcome = readRedeemOutcome(forkLogs, MAG7, WALLET);
  assert.ok(outcome);
  assert.equal(outcome.shares, 2_612_153_528_784_342_229n);
  assert.equal(outcome.stocks.length, 7);
  assert.ok(outcome.stocks.every((stock) => stock.amount > 0n && !stock.deferred));
  assert.equal(outcome.stocks.reduce((sum, stock) => sum + stock.amount, 0n), 1_887_157n);
});

test("a redeem by another wallet, or of another index, is not this wallet's", () => {
  assert.equal(readRedeemOutcome(forkLogs, MAG7, STRANGER), undefined);
  assert.equal(readRedeemOutcome(forkLogs, STRANGER, WALLET), undefined);
  assert.equal(readRedeemOutcome([], MAG7, WALLET), undefined);
});
