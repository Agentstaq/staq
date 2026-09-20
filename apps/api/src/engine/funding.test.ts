import { strict as assert } from "node:assert";
import { test } from "node:test";
import { ALLOCATION_PRIORITY, FUNDING_PRIORITY, TOKENS } from "@staq/chains";

test("only USDC may fund a save", () => {
  // The agent executes a save as a plain transfer, so this list is the set of
  // assets an agent can be told to send. One entry means one token address for
  // the agent to check a quote against, and no asset it has to predict.
  assert.deepEqual(
    FUNDING_PRIORITY.map((a) => a.symbol),
    ["USDC"]
  );
});

test("no save can ever require a non-zero transaction value", () => {
  // `value` has no agreed unit across agent runtimes: one reading "1" as ether
  // rather than wei moves a whole ETH. Activation dropped `allocateNative` for
  // exactly this reason, and a native save is the same hazard by another route.
  // The hub's minGasBuffer does not apply either, since it lives in
  // allocateNative and a plain transfer never reaches it.
  for (const asset of FUNDING_PRIORITY) {
    assert.equal(asset.isNative, false, `${asset.symbol} would need native value`);
  }
});

test("every funded save earns, because funding is the vault's own asset", () => {
  // The single pinned vault takes USDC. Funding from anything else would
  // guarantee an idle balance, so "saves are USDC" and "only USDC earns" are
  // now one fact rather than two that have to be explained against each other.
  assert.deepEqual(FUNDING_PRIORITY, [TOKENS.USDC]);
});

test("a reserve still reports and can claim everything it might hold", () => {
  // Wider than the funding list on purpose, and now much wider. A reserve is an
  // address: anyone can send anything to it, and saves funded from USDT, WETH
  // or ETH under the earlier rule are still sitting in reserves today.
  // Narrowing this would not move those funds, only stop reporting them, and an
  // unreported balance is one the owner does not know to claim.
  const held = ALLOCATION_PRIORITY.map((a) => a.symbol);
  assert.deepEqual(held, ["USDC", "USDT", "WETH", "ETH"]);
  for (const funding of FUNDING_PRIORITY) {
    assert.ok(held.includes(funding.symbol), `${funding.symbol} must also be reportable`);
  }
});
