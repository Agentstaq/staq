import { isAddressEqual, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { checkStaqIndex, isRefusal, isSkip, skip, type IndexReading, type Skip } from "@staq/core";
import { BANKR_INDEX, STAQ_INDEX_LAUNCHER, TOKENS } from "./addresses.ts";
import type { IndexBuyPool } from "./indexRouter.ts";

export type StaqIndexClient = Pick<PublicClient, "multicall">;

export const bankrIndexFactoryAbi = parseAbi([
  "function isVault(address v) view returns (bool)",
  "function predictVault(address creator, bytes32 salt) view returns (address)",
]);
export const bankrIndexPoolsAbi = parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "function poolsOf(address vault) view returns (PoolKey stableKey, PoolKey wethKey)",
]);

export const STAQ_INDEX_ANCHORS = {
  usdc: TOKENS.USDC.address,
  hook: BANKR_INDEX.hook,
  launcher: STAQ_INDEX_LAUNCHER,
} as const;

export async function readIndexReading(
  client: StaqIndexClient,
  index: Address,
  salt: Hex,
  launcher: Address = STAQ_INDEX_LAUNCHER
): Promise<IndexReading | Skip> {
  let answers;
  try {
    answers = await client.multicall({
      allowFailure: true,
      contracts: [
        { address: BANKR_INDEX.factory, abi: bankrIndexFactoryAbi, functionName: "isVault", args: [index] },
        { address: BANKR_INDEX.factory, abi: bankrIndexFactoryAbi, functionName: "predictVault", args: [launcher, salt] },
        { address: BANKR_INDEX.hook, abi: bankrIndexPoolsAbi, functionName: "poolsOf", args: [index] },
      ],
    });
  } catch {
    return skip("unpriceable", "the index could not be checked on chain");
  }
  const [isVault, launchedAt, pools] = answers;
  if (isVault.status !== "success") return skip("unpriceable", "Bankr's index factory could not be read");
  if (!isVault.result) return skip("unpriceable", `${index} is not STAQ's index: Bankr's index factory does not know it`);
  if (launchedAt.status !== "success") return skip("unpriceable", "Bankr's index factory could not say where the launcher's index is");
  if (pools.status !== "success") return skip("unpriceable", "Bankr's hook has no pool for this index");
  const [stablePool] = pools.result;
  return { index, isBankrIndex: true, launcher, launchedAt: launchedAt.result, stablePool };
}

export async function readStaqIndexPool(
  client: StaqIndexClient,
  index: Address,
  salt: Hex | undefined
): Promise<IndexBuyPool | Skip> {
  if (salt === undefined) return skip("unpriceable", "the STAQ index's launch salt is not set (STAQ_INDEX_SALT)");
  const reading = await readIndexReading(client, index, salt);
  if (isSkip(reading)) return reading;
  const checked = checkStaqIndex(reading, STAQ_INDEX_ANCHORS);
  if (isRefusal(checked)) return skip("unpriceable", `${index} is not STAQ's index: ${checked.detail}`);
  const key = reading.stablePool as IndexBuyPool["key"];
  return { index, key, zeroForOne: isAddressEqual(key.currency0, TOKENS.USDC.address) };
}
