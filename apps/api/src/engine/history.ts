import type { Address, Hash } from "viem";
import type { WalletTx } from "./pending.ts";

/**
 * A wallet's recent token-moving transactions, from Blockscout.
 *
 * Every buy or sell moves at least one ERC-20 in or out of the wallet, so its
 * token transfers find them, including a Bankr smart account's, whose trades
 * the bundler submits. Blockscout is only a finder: every hash it returns is
 * verified from its own receipt by the quote pipeline before anything saves.
 */
const BLOCKSCOUT = "https://base.blockscout.com/api/v2";

interface TransferItem {
  readonly transaction_hash: string;
  readonly timestamp: string;
}

export async function blockscoutRecentTxs(
  wallet: Address,
  since: bigint,
  fetcher: typeof fetch = fetch
): Promise<WalletTx[]> {
  const response = await fetcher(`${BLOCKSCOUT}/addresses/${wallet}/token-transfers?type=ERC-20`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`blockscout ${response.status}`);

  const body = (await response.json()) as { items?: TransferItem[] };
  return (body.items ?? [])
    .map((item) => ({
      txHash: item.transaction_hash as Hash,
      timestamp: BigInt(Math.floor(Date.parse(item.timestamp) / 1000)),
    }))
    .filter((tx) => /^0x[0-9a-fA-F]{64}$/.test(tx.txHash) && tx.timestamp >= since);
}
