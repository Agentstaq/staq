import { erc20Abi, erc4626Abi, type Address, type Hex } from "viem";
import { staqHubAbi } from "@staq/chains";
import { encodeClaim, encodeClaimAll, encodeRedeemAndClaim } from "@staq/core";
import { vaultForAsset } from "@staq/morpho";
import type { SwapClient } from "./price.ts";
import { HUB, STOCKS_INDEX, USDC } from "./tokens.ts";

export interface SavingsCall {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
  readonly purpose: "withdraw_usdc" | "withdraw_stocks";
}

export interface SavingsView {
  readonly reserve: Address;
  readonly usdc: bigint;
  readonly earning: bigint;
  readonly stocks: bigint;
  readonly withdrawAll: readonly SavingsCall[];
}

export async function readSavings(client: SwapClient, wallet: Address): Promise<SavingsView> {
  const reserve = await client.readContract({ address: HUB, abi: staqHubAbi, functionName: "reserveOf", args: [wallet] });
  const code = await client.getCode({ address: reserve });
  if (code === undefined || code === "0x") return { reserve, usdc: 0n, earning: 0n, stocks: 0n, withdrawAll: [] };

  const vault = vaultForAsset(USDC)!.address;
  const held = (address: Address) =>
    client.readContract({ address, abi: erc20Abi, functionName: "balanceOf", args: [reserve] });
  const [idle, shares, stocks] = await Promise.all([held(USDC), held(vault), held(STOCKS_INDEX)]);
  const earning =
    shares === 0n
      ? 0n
      : await client.readContract({ address: vault, abi: erc4626Abi, functionName: "convertToAssets", args: [shares] });
  const usdc = idle + earning;
  return {
    reserve,
    usdc,
    earning,
    stocks,
    withdrawAll: [
      ...(usdc === 0n
        ? []
        : [
            {
              to: reserve,
              data: (shares > 0n ? encodeRedeemAndClaim(vault, USDC) : encodeClaim(USDC, idle)) as Hex,
              value: 0n,
              purpose: "withdraw_usdc" as const,
            },
          ]),
      ...(stocks === 0n
        ? []
        : [{ to: reserve, data: encodeClaimAll([STOCKS_INDEX]) as Hex, value: 0n, purpose: "withdraw_stocks" as const }]),
    ],
  };
}
