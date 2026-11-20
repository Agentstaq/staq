import { parseAbi, type Address, type PublicClient } from "viem";
import { skip, type IndexBuyTerms, type Skip } from "@staq/core";
import { BANKR_INDEX, TOKENS } from "./addresses.ts";

export type IndexReadClient = Pick<PublicClient, "readContract">;

const indexVaultAbi = parseAbi(["function components() view returns (address[])"]);

const indexHookAbi = parseAbi([
  "function feeRatesOf(address vault) view returns ((uint16 bankrPips, uint16 creatorPips, uint16 holderPips))",
]);

const priceModuleAbi = parseAbi([
  "function price(address asset) view returns (uint256 usdE18, uint8 mode, uint64 observedAt)",
]);

export async function readIndexBuyTerms(client: IndexReadClient, index: Address): Promise<IndexBuyTerms | Skip> {
  let components: readonly Address[];
  let rates: { bankrPips: number; creatorPips: number; holderPips: number };
  let usdcPriceE18: bigint;
  try {
    [components, rates, [usdcPriceE18]] = await Promise.all([
      client.readContract({ address: index, abi: indexVaultAbi, functionName: "components" }),
      client.readContract({ address: BANKR_INDEX.hook, abi: indexHookAbi, functionName: "feeRatesOf", args: [index] }),
      client.readContract({
        address: BANKR_INDEX.priceModule,
        abi: priceModuleAbi,
        functionName: "price",
        args: [TOKENS.USDC.address],
      }),
    ]);
  } catch {
    return skip("unpriceable", "the index's buy terms could not be read");
  }

  if (components.length === 0) return skip("unpriceable", "the index has no active components");

  return {
    activeTokens: components.length,
    feeRates: {
      bankrPips: BigInt(rates.bankrPips),
      creatorPips: BigInt(rates.creatorPips),
      holderPips: BigInt(rates.holderPips),
    },
    usdcPriceE18,
  };
}
