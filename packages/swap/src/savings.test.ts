import { strict as assert } from "node:assert";
import { test } from "node:test";
import { decodeFunctionData, getAddress, isAddressEqual, parseAbi, type Address } from "viem";
import { vaultForAsset } from "@staq/morpho";
import type { SwapClient } from "./price.ts";
import { readSavings } from "./savings.ts";
import { HUB, STOCKS_INDEX, USDC } from "./tokens.ts";

const WALLET = getAddress("0x2f9af5b4f02e2c1af9b5e1a7da1bcf1b8fa7e0c1");
const RESERVE = getAddress("0x1111111111111111111111111111111111111111");
const VAULT = vaultForAsset(USDC)!.address;
const reserveAbi = parseAbi([
  "function claim(address token, uint256 amount)",
  "function claimAll(address[] tokens)",
  "function redeemAndClaim(address vault, address token)",
]);

const holding = ({ usdc = 0n, shares = 0n, stocks = 0n, open = true }) =>
  ({
    getCode: async () => (open ? "0x60" : undefined),
    readContract: async ({ address, functionName, args }: { address: Address; functionName: string; args: readonly unknown[] }) => {
      if (isAddressEqual(address, HUB)) return RESERVE;
      if (functionName === "convertToAssets") return (args[0] as bigint) * 2n;
      assert.deepEqual(args, [RESERVE]);
      return isAddressEqual(address, USDC) ? usdc : isAddressEqual(address, VAULT) ? shares : stocks;
    },
  }) as unknown as SwapClient;

const steps = async (held: Parameters<typeof holding>[0]) => {
  const { withdrawAll } = await readSavings(holding(held), WALLET);
  for (const { to, value } of withdrawAll) assert.deepEqual([to, value], [RESERVE, 0n]);
  return withdrawAll.map(({ data }) => {
    const { functionName, args } = decodeFunctionData({ abi: reserveAbi, data });
    return [functionName, ...args];
  });
};

test("withdrawing everything empties the vault, the idle USDC and the stocks, and nothing else", async () => {
  assert.deepEqual(await steps({ usdc: 5n }), [["claim", USDC, 5n]]);
  assert.deepEqual(await steps({ usdc: 5n, shares: 3n }), [["redeemAndClaim", VAULT, USDC]]);
  assert.deepEqual(await steps({ shares: 3n, stocks: 9n }), [
    ["redeemAndClaim", VAULT, USDC],
    ["claimAll", [STOCKS_INDEX]],
  ]);
});

test("savings count the idle and the earning part, and none are shown before the account is open", async () => {
  const { usdc, earning } = await readSavings(holding({ usdc: 5n, shares: 3n }), WALLET);
  assert.deepEqual([usdc, earning], [11n, 6n]);
  assert.deepEqual(await steps({ usdc: 5n, open: false }), []);
});

test("when the vault can't pay, the idle USDC can still be taken out by itself", async () => {
  const { withdrawAll } = await readSavings(holding({ usdc: 5n, shares: 3n, stocks: 9n }), WALLET);
  const { functionName, args } = decodeFunctionData({ abi: reserveAbi, data: withdrawAll[0]!.ifRefused!.data });
  assert.deepEqual([functionName, ...args], ["claim", USDC, 5n]);
  assert.equal((await readSavings(holding({ shares: 3n }), WALLET)).withdrawAll[0]!.ifRefused, undefined);
});
