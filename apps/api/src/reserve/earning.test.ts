import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isSkip } from "@staq/core";
import { vaultFor } from "@staq/morpho";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
const USDT = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2" as const;
const WETH = "0x4200000000000000000000000000000000000006" as const;
const NATIVE = "0x0000000000000000000000000000000000000000" as const;

test("only USDC is reported as earning", () => {
  // A save can be funded from any of these, but one vault is pinned and it
  // takes USDC. Telling a user their ETH savings are earning would be a lie
  // they would only catch by watching a balance that never grows.
  assert.equal(isSkip(vaultFor(USDC)), false, "USDC should have a vault");
  for (const token of [USDT, WETH, NATIVE]) {
    assert.equal(isSkip(vaultFor(token)), true, `${token} must not claim a vault`);
  }
});
