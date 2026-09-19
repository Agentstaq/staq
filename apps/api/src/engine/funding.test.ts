import { strict as assert } from "node:assert";
import { test } from "node:test";
import { ALLOCATION_PRIORITY, FUNDING_PRIORITY } from "@staq/chains";

test("stablecoins fund a save first, then WETH, then native ETH last", () => {
  // Stables first so a save keeps the dollar amount the user agreed to. ETH
  // last because it is the one that needs a gas buffer carved out first.
  assert.deepEqual(
    FUNDING_PRIORITY.map((a) => a.symbol),
    ["USDC", "USDT", "WETH", "ETH"]
  );
});

test("a reserve still reports and can claim everything it might hold", () => {
  // Wider than the funding list on purpose. A reserve is an address: anyone
  // can send anything to it, and earlier saves may predate this rule.
  // Narrowing this would not move those funds, only stop reporting them, and
  // an unreported balance is one the owner does not know to claim.
  const held = ALLOCATION_PRIORITY.map((a) => a.symbol);
  assert.deepEqual(held, ["USDC", "USDT", "WETH", "ETH"]);
  for (const funding of FUNDING_PRIORITY) {
    assert.ok(held.includes(funding.symbol), `${funding.symbol} must also be reportable`);
  }
});

test("USDC is tried before USDT, so savings land in the asset that earns", () => {
  assert.equal(FUNDING_PRIORITY[0]!.symbol, "USDC");
});
