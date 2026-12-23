import { encodeFunctionData, encodeAbiParameters, keccak256, parseAbi, type Address, type Hash, type Hex } from "viem";
import { computeActivationRef, BASE_CHAIN_ID } from "@staq/chains";
import { encodeApprove, encodeClaim, encodeClaimAll, encodeRedeemAndClaim, encodeSave } from "@staq/core";
import { usd } from "./money.ts";
import { HUB, USDC, VAULT, VAULT_NAME } from "./pins.ts";

export interface Call {
  readonly to: Address;
  readonly data: Hex;
  readonly what: string;
  readonly value?: bigint;
  readonly optional?: true;
}

export const OPENING_UNITS = 1n;

export const reserveAbi = parseAbi([
  "function owner() view returns (address)",
  "function feeConfig() view returns (address)",
  "function vaultPrincipal(address vault) view returns (uint256)",
  "function investInVault(address vault, uint256 amount)",
  "function redeemFromVault(address vault, uint256 shares)",
  "event Claimed(address indexed token, uint256 amount)",
  "event Invested(address indexed vault, uint256 assets, uint256 shares)",
]);

export const setBudget = (budget: bigint): Call => ({
  to: USDC,
  data: encodeApprove(HUB, budget) as Hex,
  what: budget === 0n ? "set the savings budget to zero" : `allow STAQ to save up to ${usd(budget)} of USDC, and no more`,
});

export const openSavings = (wallet: Address): Call => ({
  to: HUB,
  data: encodeSave(USDC, OPENING_UNITS, computeActivationRef(BASE_CHAIN_ID, wallet)) as Hex,
  what: "open the savings account (moves $0.000001 into it)",
});

export const save = (amount: bigint, ref: Hash): Call => ({
  to: HUB,
  data: encodeSave(USDC, amount, ref) as Hex,
  what: `save ${usd(amount)}`,
});

export const startEarning = (reserve: Address, amount: bigint): Call => ({
  to: reserve,
  data: encodeFunctionData({ abi: reserveAbi, functionName: "investInVault", args: [VAULT, amount] }),
  what: `put ${usd(amount)} of the savings to work in ${VAULT_NAME}`,
});

export const stopEarning = (reserve: Address, shares: bigint): Call => ({
  to: reserve,
  data: encodeFunctionData({ abi: reserveAbi, functionName: "redeemFromVault", args: [VAULT, shares] }),
  what: "take enough out of the vault",
});

export const withdrawUsdc = (reserve: Address, amount: bigint): Call => ({
  to: reserve,
  data: encodeClaim(USDC, amount) as Hex,
  what: `withdraw ${usd(amount)} to the wallet`,
});

export const withdrawAllUsdc = (reserve: Address): Call => ({
  to: reserve,
  data: encodeRedeemAndClaim(VAULT, USDC) as Hex,
  what: "withdraw all USDC savings to the wallet",
});

export const withdrawTokens = (reserve: Address, tokens: readonly { address: Address; symbol: string }[]): Call => ({
  to: reserve,
  data: encodeClaimAll(tokens.map((token) => token.address)) as Hex,
  what: `withdraw ${tokens.map((token) => token.symbol).join(", ")} to the wallet`,
});

export function commandRef(wallet: Address, amount: bigint, salt: Hex): Hash {
  return keccak256(
    encodeAbiParameters(
      [{ type: "string" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }],
      ["staq.now.v1", BigInt(BASE_CHAIN_ID), wallet, amount, salt]
    )
  );
}
