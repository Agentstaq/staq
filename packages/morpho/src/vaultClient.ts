import {
  encodeFunctionData,
  erc20Abi,
  isAddressEqual,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { skip, type Skip, type TokenBaseUnits } from "@staq/core";
import { isAllowedVault, vaultForAsset, type VaultSpec } from "./vaults.ts";

export type VaultReadClient = Pick<PublicClient, "readContract">;

export const erc4626Abi = [
  {
    type: "function",
    name: "asset",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
    outputs: [{ name: "shares", type: "uint256" }],
  },
  {
    type: "function",
    name: "redeem",
    stateMutability: "nonpayable",
    inputs: [
      { name: "shares", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ name: "assets", type: "uint256" }],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ name: "shares", type: "uint256" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "convertToAssets",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "previewRedeem",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "maxWithdraw",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

export interface VaultPosition {
  readonly vault: Address;
  readonly shares: bigint;
  readonly assets: TokenBaseUnits;
  readonly liquidAssets: TokenBaseUnits;
}

export async function verifyVault(
  client: VaultReadClient,
  vault: VaultSpec
): Promise<{ ok: boolean; problem?: string }> {
  try {
    const asset = await client.readContract({
      address: vault.address,
      abi: erc4626Abi,
      functionName: "asset",
    });

    if (!isAddressEqual(asset, vault.asset)) {
      return { ok: false, problem: `vault asset is ${asset}, expected ${vault.asset}` };
    }

    return { ok: true };
  } catch {
    return { ok: false, problem: "vault is unreadable or not ERC-4626" };
  }
}

export async function readPosition(
  client: VaultReadClient,
  vault: Address,
  reserve: Address
): Promise<VaultPosition | Skip> {
  if (!isAllowedVault(vault)) return skip("unpriceable", "vault is not on the allowlist");

  const [shares, liquidAssets] = await Promise.all([
    client.readContract({
      address: vault,
      abi: erc4626Abi,
      functionName: "balanceOf",
      args: [reserve],
    }),
    client.readContract({
      address: vault,
      abi: erc4626Abi,
      functionName: "maxWithdraw",
      args: [reserve],
    }),
  ]);

  const assets =
    shares === 0n
      ? 0n
      : await client.readContract({
          address: vault,
          abi: erc4626Abi,
          functionName: "previewRedeem",
          args: [shares],
        });

  return { vault, shares, assets, liquidAssets };
}

export interface VaultCall {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
  readonly description: string;
}

export function buildDepositCalls(
  vault: VaultSpec,
  reserve: Address,
  amount: TokenBaseUnits
): VaultCall[] | Skip {
  if (amount <= 0n) return skip("dust", "nothing to deposit");
  if (!isAllowedVault(vault.address)) return skip("disabled", "vault is not on the allowlist");

  return [
    {
      to: vault.asset,
      data: encodeApprove(vault.address, amount),
      value: 0n,
      description: `approve ${amount} ${vault.assetSymbol} to ${vault.name}`,
    },
    {
      to: vault.address,
      data: encodeDeposit(amount, reserve),
      value: 0n,
      description: `deposit ${amount} ${vault.assetSymbol} into ${vault.name}`,
    },
  ];
}

export function buildRedeemCall(
  vault: VaultSpec,
  reserve: Address,
  shares: bigint
): VaultCall | Skip {
  if (shares <= 0n) return skip("dust", "nothing to redeem");
  if (!isAllowedVault(vault.address)) return skip("disabled", "vault is not on the allowlist");

  return {
    to: vault.address,
    data: encodeRedeem(shares, reserve),
    value: 0n,
    description: `redeem ${shares} shares of ${vault.name} into the reserve`,
  };
}

export function vaultFor(asset: Address): VaultSpec | Skip {
  const vault = vaultForAsset(asset);
  return vault ?? skip("disabled", "no verified vault for this asset");
}

function encodeApprove(spender: Address, amount: bigint): Hex {
  return encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] });
}

function encodeDeposit(assets: bigint, receiver: Address): Hex {
  return encodeFunctionData({ abi: erc4626Abi, functionName: "deposit", args: [assets, receiver] });
}

function encodeRedeem(shares: bigint, receiver: Address): Hex {
  return encodeFunctionData({
    abi: erc4626Abi,
    functionName: "redeem",
    args: [shares, receiver, receiver],
  });
}
