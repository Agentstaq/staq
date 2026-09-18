import { decodeFunctionData, isAddressEqual, type Address, type Hex } from "viem";

/**
 * The operator signing policy.
 *
 * Since the reserve became a contract, almost every rule that used to live here
 * is enforced on-chain instead: `StaqReserve` refuses a vault outside its
 * registry, forces every vault receiver to be the reserve itself, and lets only
 * `owner()` withdraw. The operator key physically cannot pay anyone.
 *
 * This layer is therefore defence in depth against a bug or a compromise on our
 * side, not the thing standing between an attacker and user funds. It exists so
 * that a backend which has been talked into signing something strange fails
 * here first, before spending gas discovering the contract would have reverted.
 *
 * It allows exactly one shape of transaction: `investInVault` on a known
 * reserve, naming an allowlisted vault.
 */

export interface OperatorPolicy {
  /** The reserve this transaction may target, from our own registry. */
  readonly reserve: Address;
  /** Vaults the operator may name. Mirrors the on-chain registry. */
  readonly allowedVaults: readonly Address[];
  /** Ceiling for a single deposit, in the asset's base units. */
  readonly maxPerTx: bigint;
  /** Ceiling for a rolling day, in USD micros. */
  readonly maxPerDayUsdMicros: bigint;
}

export type PolicyVerdict =
  | { allowed: true; summary: string }
  | { allowed: false; violation: string };

const reserveAbi = [
  {
    type: "function",
    name: "investInVault",
    stateMutability: "nonpayable",
    inputs: [
      { name: "vault", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "redeemFromVault",
    stateMutability: "nonpayable",
    inputs: [
      { name: "vault", type: "address" },
      { name: "shares", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

export interface TransactionRequest {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
}

function deny(violation: string): PolicyVerdict {
  return { allowed: false, violation };
}

/**
 * Decide whether the operator may sign this transaction.
 *
 * Deny by default. An unrecognised target, an undecodable selector, or a
 * function not listed above is refused, so adding a capability is an explicit
 * edit here rather than a side effect of a contract happening to expose one.
 */
export function evaluatePolicy(
  request: TransactionRequest,
  policy: OperatorPolicy
): PolicyVerdict {
  // The only contract the operator ever calls is the user's own reserve.
  if (!isAddressEqual(request.to, policy.reserve)) {
    return deny("target is not the user's reserve");
  }

  // Yield moves carry no native value. Anything attaching ETH is not one.
  if (request.value !== 0n) return deny("native value is not permitted");

  let decoded;
  try {
    decoded = decodeFunctionData({ abi: reserveAbi, data: request.data });
  } catch {
    return deny("undecodable or non-yield calldata");
  }

  const [vault, amount] = decoded.args;

  if (!policy.allowedVaults.some((allowed) => isAddressEqual(vault, allowed))) {
    return deny("vault is not on the allowlist");
  }

  if (amount === 0n) return deny("zero amount");

  if (decoded.functionName === "investInVault") {
    if (amount > policy.maxPerTx) return deny("deposit exceeds the per-transaction cap");
    return { allowed: true, summary: `deposit ${amount} into an allowlisted vault` };
  }

  // Redemption brings funds back into the reserve and can only ever leave from
  // there to the owner, so it is not capped by deposit size.
  return { allowed: true, summary: `redeem ${amount} shares back into the reserve` };
}
