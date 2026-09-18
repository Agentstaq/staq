import { encodeAbiParameters, keccak256, type Hash } from "viem";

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
