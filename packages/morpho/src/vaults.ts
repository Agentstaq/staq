import { getAddress, type Address } from "viem";

/**
 * The vault allowlist.
 *
 * Vault selection is never an LLM decision and never a user-supplied address.
 * A Morpho vault is a contract that takes custody of the deposit and whose
 * risk comes from its curator, its collateral and its liquidity, none of which
 * an agent can assess from a chat message. So the set lives here, in code,
 * pinned per asset, and everything downstream can only choose *from* it.
 */

export interface VaultSpec {
  readonly address: Address;
  readonly name: string;
  readonly asset: Address;
  readonly assetSymbol: string;
  readonly assetDecimals: number;
  readonly chainId: number;
  /** Set once the address has been confirmed on-chain against Morpho's registry. */
  readonly verified: boolean;
}

export const BASE_CHAIN_ID = 8453;

const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const WETH = getAddress("0x4200000000000000000000000000000000000006");

/**
 * Pinned vaults, to be filled in from Morpho's Base deployment and marked
 * `verified` only after `verifyVault` has confirmed the vault's `asset()` and
 * that it is a real Morpho vault. Until then the yield path refuses to run,
 * which is the correct failure: no yield is better than a deposit into an
 * address nobody checked.
 */
export const VAULT_ALLOWLIST: readonly VaultSpec[] = [];

export function vaultForAsset(asset: Address, chainId = BASE_CHAIN_ID): VaultSpec | undefined {
  return VAULT_ALLOWLIST.find(
    (vault) =>
      vault.chainId === chainId &&
      vault.verified &&
      vault.asset.toLowerCase() === asset.toLowerCase()
  );
}

export function isAllowedVault(address: Address, chainId = BASE_CHAIN_ID): boolean {
  return VAULT_ALLOWLIST.some(
    (vault) =>
      vault.chainId === chainId &&
      vault.verified &&
      vault.address.toLowerCase() === address.toLowerCase()
  );
}

export const SUPPORTED_YIELD_ASSETS = [
  { address: USDC, symbol: "USDC", decimals: 6 },
  { address: WETH, symbol: "WETH", decimals: 18 },
] as const;
