import { encodeAbiParameters, keccak256, type Address, type Hash } from "viem";

/**
 * The idempotency key for an allocation.
 *
 * Deterministic on purpose: `ref = keccak256(chainId, sourceTxHash)`. The same
 * source transaction always produces the same ref, so a retry, a duplicate
 * webhook, or an agent that fires twice all converge on one allocation instead
 * of two. A random or time-based id (`"0xRef" + Date.now()`) defeats the
 * onchain replay check entirely, because every attempt looks new.
 */
export function computeRef(chainId: number, sourceTxHash: Hash): Hash {
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "bytes32" }],
      [BigInt(chainId), sourceTxHash]
    )
  );
}

/**
 * The `ref` for an activation call.
 *
 * Activation is an `allocate` whose purpose is the side effect: `StaqHub`
 * deploys a user's reserve clone only inside `_prepare`, so a reserve funded
 * purely by plain transfers holds real tokens at an address with no code.
 *
 * Namespaced away from `computeRef` so an activation can never consume the
 * `ref` of a real save, which the hub would then refuse as a replay. It is
 * deterministic per owner on purpose: if the reserve is already deployed the
 * ref has been spent, `allocate` reverts with `RefUsed`, and a duplicate
 * activation fails closed instead of depositing twice.
 */
export function computeActivationRef(chainId: number, owner: Address): Hash {
  return keccak256(
    encodeAbiParameters(
      [{ type: "string" }, { type: "uint256" }, { type: "address" }],
      ["staq.activate.v1", BigInt(chainId), owner]
    )
  );
}
