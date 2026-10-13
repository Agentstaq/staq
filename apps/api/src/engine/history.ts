import { TOKENS } from "@staq/chains";
import { parseAbiItem, type Address, type Hash } from "viem";
import type { WalletTx } from "./pending.ts";

/**
 * A wallet's recent token-moving transactions, read from the chain.
 *
 * Every buy or sell moves at least one ERC-20 in or out of the wallet, so its
 * `Transfer` logs find them, including a Bankr smart account's, whose trades a
 * bundler submits. This used to ask Blockscout, which then started answering
 * with a bot challenge; the chain is the only source that cannot do that.
 *
 * Only the tokens a quote can value are read: USDC, USDT and WETH, which is
 * also how an ETH leg settles. A trade with none of them cannot be valued, so
 * it is not missed. Naming them is also what lets publicnode, the fallback
 * RPC, answer at all: it refuses a log query that names no contract.
 *
 * Public RPCs cap `eth_getLogs` at 500 blocks, so the window is read in chunks
 * and capped at `MAX_HISTORY_BLOCKS`, about 5 hours on Base. The catch-up runs
 * every 3 hours, so that is two hours of slack, and it stays inside the roughly
 * 10,000 recent blocks publicnode serves without an archive token. Every hash
 * found here is still verified from its own receipt before anything saves.
 */

export const LOG_CHUNK_BLOCKS = 500n;
export const MAX_HISTORY_BLOCKS = 9_000n;
/** The tokens a quote can value, and so the only ones worth reading. */
export const HISTORY_TOKENS: readonly Address[] = [
  TOKENS.USDC.address as Address,
  TOKENS.USDT.address as Address,
  TOKENS.WETH.address as Address,
];
/** Base produces a block every 2 seconds. */
const SECONDS_PER_BLOCK = 2n;

const transferEvent = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)"
);

export interface LogClient {
  getBlockNumber(): Promise<bigint>;
  getLogs(args: {
    address: Address[];
    event: typeof transferEvent;
    args: { from?: Address; to?: Address };
    fromBlock: bigint;
    toBlock: bigint;
  }): Promise<{ transactionHash: Hash | null; blockNumber: bigint | null }[]>;
}

export async function chainRecentTxs(
  client: LogClient,
  wallet: Address,
  since: bigint,
  now: bigint
): Promise<WalletTx[]> {
  const head = await client.getBlockNumber();
  const wanted = now > since ? (now - since) / SECONDS_PER_BLOCK + 150n : 150n;
  const span = wanted < MAX_HISTORY_BLOCKS ? wanted : MAX_HISTORY_BLOCKS;
  const start = head > span ? head - span : 0n;

  const found = new Map<string, bigint>();
  for (let from = start; from <= head; from += LOG_CHUNK_BLOCKS) {
    const to = from + LOG_CHUNK_BLOCKS - 1n < head ? from + LOG_CHUNK_BLOCKS - 1n : head;
    const [sent, received] = await Promise.all([
      client.getLogs({ address: [...HISTORY_TOKENS], event: transferEvent, args: { from: wallet }, fromBlock: from, toBlock: to }),
      client.getLogs({ address: [...HISTORY_TOKENS], event: transferEvent, args: { to: wallet }, fromBlock: from, toBlock: to }),
    ]);
    for (const log of [...sent, ...received]) {
      if (log.transactionHash && log.blockNumber !== null) {
        found.set(log.transactionHash.toLowerCase(), log.blockNumber);
      }
    }
  }

  return [...found.entries()]
    .map(([txHash, block]) => ({
      txHash: txHash as Hash,
      // Estimated from the block height, which is all the finder needs: the
      // window overlaps the last run, and the claim stops a double payment.
      timestamp: now - (head - block) * SECONDS_PER_BLOCK,
    }))
    .sort((a, b) => (a.timestamp > b.timestamp ? -1 : a.timestamp < b.timestamp ? 1 : 0));
}
