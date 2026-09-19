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
export const VAULT_ALLOWLIST: readonly VaultSpec[] = [
  {
    // Gauntlet USDC Prime. Confirmed on Base mainnet 2026-09-19:
    //   - asset() is USDC above, and totalAssets() was about $419M
    //   - MetaMorpho V1, not V2: it has MORPHO() and supplyQueueLength(),
    //     which V2 does not. That matters twice. V2's maxWithdraw always
    //     returns zero, which would make every claim refuse on the liquidity
    //     check below; and gate contracts, which can block a contract
    //     depositor, are a V2 feature, so there are none here.
    //   - the official MetaMorpho factory
    //     0xA9c3D3a366466Fa809d1Ae982Fb2c46E5fC41101 returns
    //     isMetaMorpho(vault) = true, and false for an unrelated address
    //   - the factory and the vault both report MORPHO() as canonical Morpho
    //     Blue 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb, which matches
    //     Morpho's own documented Base deployment
    //   - maxWithdraw returns non-zero for real holders, checked against two
    //
    // The address came from Morpho's API rather than a search result, because
    // the API carries the factory that proves the vault is not a lookalike.
    // It is also the sole entry of the ownerless StaqVaultRegistry on chain,
    // so this list and that registry must agree: the registry is what the
    // contracts enforce, and this is only what the service offers.
    address: getAddress("0xeE8F4eC5672F09119b96Ab6fB59C27E1b7e44b61"),
    name: "Gauntlet USDC Prime",
    asset: USDC,
    assetSymbol: "USDC",
    assetDecimals: 6,
    chainId: BASE_CHAIN_ID,
    verified: true,
  },
];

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
