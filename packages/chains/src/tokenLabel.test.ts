import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Address } from "viem";
import { readTokenLabels, type TokenLabelClient } from "./tokenLabel.ts";

const AMZNC: Address = "0xb200000000000000000000000000000000000001";
const MSFTC: Address = "0xb200000000000000000000000000000000000002";

interface Call {
  readonly address: Address;
  readonly functionName: string;
}

test("every token's symbol and decimals come back from one multicall, in order", async () => {
  const requests: Call[][] = [];
  const client = {
    multicall: async ({ contracts }: { contracts: Call[] }) => {
      requests.push(contracts);
      return contracts.map((call) => ({
        status: "success",
        result: call.functionName === "symbol" ? (call.address === AMZNC ? "AMZNc" : "MSFTc") : 8,
      }));
    },
  } as unknown as TokenLabelClient;
  assert.deepEqual(await readTokenLabels(client, [AMZNC, MSFTC]), [
    { symbol: "AMZNc", decimals: 8 },
    { symbol: "MSFTc", decimals: 8 },
  ]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.length, 4);
});

test("a read that fails drops only that label, and a failed multicall drops them all, never the tokens", async () => {
  const partly = {
    multicall: async ({ contracts }: { contracts: Call[] }) =>
      contracts.map((call) =>
        call.address === MSFTC && call.functionName === "symbol"
          ? { status: "failure", error: new Error("reverted") }
          : { status: "success", result: call.functionName === "symbol" ? "AMZNc" : 8 }
      ),
  } as unknown as TokenLabelClient;
  assert.deepEqual(await readTokenLabels(partly, [AMZNC, MSFTC]), [{ symbol: "AMZNc", decimals: 8 }, { decimals: 8 }]);

  const down = {
    multicall: async () => {
      throw new Error("rpc down");
    },
  } as unknown as TokenLabelClient;
  assert.deepEqual(await readTokenLabels(down, [AMZNC, MSFTC]), [{}, {}]);
  assert.deepEqual(await readTokenLabels(down, []), []);
});
