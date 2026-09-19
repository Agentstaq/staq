import { strict as assert } from "node:assert";
import { test } from "node:test";
import { hasCode } from "./code.ts";

const ADDR = "0x42B2B89e71cA327FBC391b8e51940895eEa09e1e" as const;
const client = (code: `0x${string}` | undefined) => ({ getCode: async () => code });

test("an address with no code is reported as having none, in every shape a node returns", async () => {
  // This is the whole point of the helper. viem returns `undefined` for an
  // address with no code, while a check written against `"0x"` alone reports
  // the exact opposite of the truth. A live reserve holding 200000 USDC was
  // reported as deployed because of precisely that.
  assert.equal(await hasCode(client(undefined), ADDR), false);
  assert.equal(await hasCode(client("0x"), ADDR), false);
});

test("an address with code is reported as having it", async () => {
  assert.equal(await hasCode(client("0x6080604052"), ADDR), true);
});
