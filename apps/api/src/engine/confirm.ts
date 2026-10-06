import { decodeEventLog, isAddressEqual, parseAbiItem, type Address, type Hash } from "viem";

/**
 * Whether a transaction really is the save it is reported to be.
 *
 * "Lifetime saved" used to be the sum of every allocation STAQ quoted, which
 * counts saves that were never sent: a blocked transfer, a dropped turn, a
 * quote someone merely looked at. A save counts only once its own transaction
 * is on chain, succeeded, and moved exactly the quoted amount of the quoted
 * token from the wallet into that wallet's reserve.
 */

const transferEvent = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)"
);

export interface SaveReceipt {
  readonly status: "success" | "reverted";
  readonly blockNumber: bigint;
  readonly logs: readonly { address: Address; topics: readonly Hash[]; data: Hash }[];
}

export function isSaveTransfer(
  receipt: SaveReceipt,
  expected: { wallet: Address; reserve: Address; token: Address; amount: bigint; notBefore: bigint }
): boolean {
  if (receipt.status !== "success") return false;
  // A save follows its trade. One mined earlier cannot be the save for it.
  if (receipt.blockNumber < expected.notBefore) return false;

  return receipt.logs.some((log) => {
    if (!isAddressEqual(log.address, expected.token)) return false;
    try {
      const { args } = decodeEventLog({
        abi: [transferEvent],
        data: log.data,
        topics: log.topics as [Hash, ...Hash[]],
      });
      return (
        isAddressEqual(args.from, expected.wallet) &&
        isAddressEqual(args.to, expected.reserve) &&
        args.value === expected.amount
      );
    } catch {
      return false;
    }
  });
}
