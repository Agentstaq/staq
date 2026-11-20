import { getAddress, type Address } from "viem";

export interface VaultSpec {
  readonly address: Address;
  readonly name: string;
  readonly asset: Address;
  readonly assetSymbol: string;
  readonly assetDecimals: number;
  readonly chainId: number;
  readonly verified: boolean;
}

export const BASE_CHAIN_ID = 8453;

const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const WETH = getAddress("0x4200000000000000000000000000000000000006");

export const VAULT_ALLOWLIST: readonly VaultSpec[] = [
  {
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
