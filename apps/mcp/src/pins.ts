import { getAddress } from "viem";
import { TOKENS } from "@staq/chains";
import { vaultForAsset } from "@staq/morpho";

export const HUB = getAddress("0xBAd52264820F196258728ddBd2B6eE9076042b5A");
export const STOCKS_INDEX = getAddress("0x4d96130C590aE8e40fFA863b5e10AD8e198a7342");
export const USDC = TOKENS.USDC.address;

const earnVault = vaultForAsset(USDC);
if (earnVault === undefined) throw new Error("no pinned vault for USDC");

export const VAULT = earnVault.address;
export const VAULT_NAME = earnVault.name;
