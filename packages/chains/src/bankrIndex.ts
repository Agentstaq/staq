import { erc20Abi, parseAbi, type Address, type PublicClient } from "viem";
import { isSkip, skip, type IndexBuyTerms, type IndexNav, type Skip } from "@staq/core";
import { BANKR_INDEX, TOKENS } from "./addresses.ts";

export type IndexReadClient = Pick<PublicClient, "readContract">;

const indexVaultAbi = parseAbi(["function components() view returns (address[])"]);

const indexHookAbi = parseAbi([
  "function feeRatesOf(address vault) view returns ((uint16 bankrPips, uint16 creatorPips, uint16 holderPips))",
]);

const priceModuleAbi = parseAbi([
  "function price(address asset) view returns (uint256 usdE18, uint8 mode, uint64 observedAt)",
]);

const indexLensAbi = parseAbi([
  "function navUsdE18(address vault) view returns (uint256 nav, uint256 circulating, uint256 navPerShareE18, bool complete)",
]);

const NAV_PER_SHARE_SCALE = 10n ** 18n;
const USD_E18_PER_USD_MICRO = 10n ** 12n;

export interface IndexHolding {
  readonly shares: bigint;
  readonly valueUsdMicros?: bigint;
}

export async function readIndexHolding(
  client: IndexReadClient,
  index: Address,
  holder: Address
): Promise<IndexHolding | Skip> {
  let shares: bigint;
  try {
    shares = await client.readContract({ address: index, abi: erc20Abi, functionName: "balanceOf", args: [holder] });
  } catch {
    return skip("unpriceable", "the index balance could not be read");
  }
  if (shares === 0n) return { shares, valueUsdMicros: 0n };

  const nav = await readIndexNav(client, index);
  if (isSkip(nav) || !nav.complete) return { shares };
  return { shares, valueUsdMicros: (shares * nav.navPerShareE18) / NAV_PER_SHARE_SCALE / USD_E18_PER_USD_MICRO };
}

export async function readIndexNav(client: IndexReadClient, index: Address): Promise<IndexNav | Skip> {
  try {
    const [, , navPerShareE18, complete] = await client.readContract({
      address: BANKR_INDEX.lens,
      abi: indexLensAbi,
      functionName: "navUsdE18",
      args: [index],
    });
    return { navPerShareE18, complete };
  } catch {
    return skip("unpriceable", "the index's NAV could not be read");
  }
}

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
