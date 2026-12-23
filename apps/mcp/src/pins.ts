import { TOKENS } from "@staq/chains";
import { vaultForAsset } from "@staq/morpho";

export { HUB, STOCKS_INDEX } from "@staq/swap";
export const USDC = TOKENS.USDC.address;

const earnVault = vaultForAsset(USDC);
if (earnVault === undefined) throw new Error("no pinned vault for USDC");

export const VAULT = earnVault.address;
export const VAULT_NAME = earnVault.name;
