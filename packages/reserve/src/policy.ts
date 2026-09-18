import {
  decodeFunctionData,
  erc20Abi,
  isAddressEqual,
  type Address,
  type Hex,
} from "viem";

/**
 * The signing policy.
 *
 * This is the load-bearing security control of the Dynamic path. With a
 * server-side wallet there is no contract standing between a signing request
 * and the user's money, so the policy has to do that job: every transaction the
 * reserve signs is decoded here and matched against an allowlist before a
 * signature exists.
 *
 * It checks calldata arguments, not just the target contract. A policy that
 * allows "any call to USDC" allows `transfer(attacker, balance)`.
 */

export interface ReservePolicy {
  /** The reserve this policy is for. */
  readonly reserve: Address;
  /** The only address a claim may ever pay: the user's registered wallet. */
  readonly claimRecipient: Address;
  /** Token contracts the reserve may call at all. */
  readonly allowedTokens: readonly Address[];
  /** Morpho vaults the reserve may deposit into or redeem from. */
  readonly allowedVaults: readonly Address[];
  /** Maximum value moved in a single transaction, in the token's base units. */
  readonly maxPerTx: bigint;
  /** Maximum total moved in a rolling day, in USD micros. */
  readonly maxPerDayUsdMicros: bigint;
}

export type PolicyVerdict =
  | { allowed: true; summary: string }
  | { allowed: false; violation: string };

function deny(violation: string): PolicyVerdict {
  return { allowed: false, violation };
}

function allow(summary: string): PolicyVerdict {
  return { allowed: true, summary };
}

const erc4626Abi = [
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
    name: "redeem",
    stateMutability: "nonpayable",
    inputs: [
      { name: "shares", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ name: "assets", type: "uint256" }],
  },
] as const;

export interface TransactionRequest {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
}

/**
 * Decide whether the reserve may sign this transaction.
 *
 * Deny by default: an unrecognised target, an undecodable selector, or a
 * function not on the list below is refused. Adding a capability is an explicit
 * edit here, never an accident of a contract happening to be reachable.
 */
export function evaluatePolicy(
  request: TransactionRequest,
  policy: ReservePolicy
): PolicyVerdict {
  const isToken = policy.allowedTokens.some((token) => isAddressEqual(request.to, token));
  const isVault = policy.allowedVaults.some((vault) => isAddressEqual(request.to, vault));

  if (!isToken && !isVault) return deny("target is not a pinned token or vault");

  // Native value is never part of a reserve operation: the assets are ERC-20.
  if (request.value !== 0n) return deny("native value is not permitted");

  if (isToken) return evaluateTokenCall(request, policy);
  return evaluateVaultCall(request, policy);
}

function evaluateTokenCall(request: TransactionRequest, policy: ReservePolicy): PolicyVerdict {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: erc20Abi, data: request.data });
  } catch {
    return deny("undecodable token calldata");
  }

  switch (decoded.functionName) {
    case "transfer": {
      const [to, amount] = decoded.args;
      // The single most important line in this file: a reserve transfer can
      // only ever pay the wallet the user registered. Not a wallet from the
      // request, not one the Hub returned, not one an agent was talked into.
      if (!isAddressEqual(to, policy.claimRecipient)) {
        return deny("transfer recipient is not the registered wallet");
      }
      if (amount > policy.maxPerTx) return deny("amount exceeds the per-transaction cap");
      return allow(`transfer ${amount} to the registered wallet`);
    }

    case "approve": {
      const [spender, amount] = decoded.args;
      // Approvals exist only so a pinned vault can pull a deposit.
      if (!policy.allowedVaults.some((vault) => isAddressEqual(spender, vault))) {
        return deny("approval spender is not a pinned vault");
      }
      if (amount > policy.maxPerTx) return deny("approval exceeds the per-transaction cap");
      return allow(`approve ${amount} to a pinned vault`);
    }

    default:
      return deny(`token function ${decoded.functionName} is not permitted`);
  }
}

function evaluateVaultCall(request: TransactionRequest, policy: ReservePolicy): PolicyVerdict {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: erc4626Abi, data: request.data });
  } catch {
    return deny("undecodable vault calldata");
  }

  switch (decoded.functionName) {
    case "deposit": {
      const [assets, receiver] = decoded.args;
      // Shares must be minted to the reserve. A deposit that credits someone
      // else is a gift, paid for with the user's savings.
      if (!isAddressEqual(receiver, policy.reserve)) {
        return deny("deposit receiver is not the reserve");
      }
      if (assets > policy.maxPerTx) return deny("deposit exceeds the per-transaction cap");
      return allow(`deposit ${assets} into a pinned vault`);
    }

    case "withdraw": {
      const [assets, receiver, owner] = decoded.args;
      if (!isAddressEqual(owner, policy.reserve)) return deny("withdraw owner is not the reserve");
      if (!isAddressEqual(receiver, policy.reserve)) {
        return deny("withdraw receiver is not the reserve");
      }
      if (assets > policy.maxPerTx) return deny("withdrawal exceeds the per-transaction cap");
      return allow(`withdraw ${assets} back into the reserve`);
    }

    case "redeem": {
      const [shares, receiver, owner] = decoded.args;
      if (!isAddressEqual(owner, policy.reserve)) return deny("redeem owner is not the reserve");
      // Funds come home to the reserve first; paying the user is a separate,
      // separately-checked transfer. Redeeming straight to an arbitrary
      // receiver would bypass the claim recipient check above.
      if (!isAddressEqual(receiver, policy.reserve)) {
        return deny("redeem receiver is not the reserve");
      }
      return allow(`redeem ${shares} shares back into the reserve`);
    }

    default:
      // Unreachable while the ABI above lists exactly the three permitted
      // functions, but kept so that adding a function to that ABI denies by
      // default instead of silently becoming allowed.
      return deny("vault function is not permitted");
  }
}
