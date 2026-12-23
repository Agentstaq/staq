import { TOKENS } from "@staq/chains";
import { parseAbiItem, type Address, type Hash } from "viem";
import type { WalletTx } from "./pending.ts";

export const MAX_LOG_CHUNK_BLOCKS = 50_000n;
export const MIN_LOG_CHUNK_BLOCKS = 500n;
export const MAX_HISTORY_SECONDS = 24n * 3_600n;
export const PACE_SAMPLE_BLOCKS = 10_000n;
const MARGIN_SECONDS = 300n;

export const HISTORY_TOKENS: readonly Address[] = [
  TOKENS.USDC.address as Address,
  TOKENS.USDT.address as Address,
  TOKENS.WETH.address as Address,
];

const transferEvent = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)"
);

interface TransferLog {
  readonly transactionHash: Hash | null;
  readonly blockNumber: bigint | null;
  readonly args: { readonly value?: bigint };
}

export interface LogClient {
  getBlock(args?: { blockNumber: bigint }): Promise<{ number: bigint | null; timestamp: bigint }>;
  getLogs(args: {
    address: Address[];
    event: typeof transferEvent;
    args: { from?: Address; to?: Address };
    fromBlock: bigint;
    toBlock: bigint;
  }): Promise<TransferLog[]>;
}

const smaller = (a: bigint, b: bigint) => (a < b ? a : b);

export async function chainRecentTxs(client: LogClient, wallet: Address, since: bigint): Promise<WalletTx[]> {
  const head = await client.getBlock();
  if (head.number === null || head.number === 0n) return [];
  const headBlock = head.number;

  const paceBlocks = smaller(headBlock, PACE_SAMPLE_BLOCKS);
  const paceStart = await client.getBlock({ blockNumber: headBlock - paceBlocks });
  const paceSeconds = head.timestamp > paceStart.timestamp ? head.timestamp - paceStart.timestamp : 1n;

  const age = head.timestamp > since ? head.timestamp - since : 0n;
  const seconds = smaller(age, MAX_HISTORY_SECONDS) + MARGIN_SECONDS;
  const span = smaller((seconds * paceBlocks) / paceSeconds + 1n, headBlock);

  const found = new Map<string, bigint>();
  const oldest = headBlock - span;
  let chunk = MAX_LOG_CHUNK_BLOCKS;
  let to = headBlock;
  while (to >= oldest) {
    const from = to - oldest + 1n > chunk ? to - chunk + 1n : oldest;
    let logs: TransferLog[];
    try {
      logs = await transfersOf(client, wallet, from, to);
    } catch (error) {
      if (chunk > MIN_LOG_CHUNK_BLOCKS) {
        chunk = chunk / 2n > MIN_LOG_CHUNK_BLOCKS ? chunk / 2n : MIN_LOG_CHUNK_BLOCKS;
        continue;
      }
      if (to === headBlock) throw error;
      break;
    }
    for (const log of logs) {
      if (log.transactionHash === null || log.blockNumber === null || log.args.value === 0n) continue;
      found.set(log.transactionHash.toLowerCase(), log.blockNumber);
    }
    to = from - 1n;
  }

  return [...found.entries()]
    .sort(([, a], [, b]) => (a > b ? -1 : a < b ? 1 : 0))
    .map(([txHash, block]) => ({
      txHash: txHash as Hash,
      timestamp: head.timestamp - ((headBlock - block) * paceSeconds) / paceBlocks,
    }));
}

async function transfersOf(client: LogClient, wallet: Address, fromBlock: bigint, toBlock: bigint) {
  const query = { address: [...HISTORY_TOKENS], event: transferEvent, fromBlock, toBlock };
  const [sent, received] = await Promise.all([
    client.getLogs({ ...query, args: { from: wallet } }),
    client.getLogs({ ...query, args: { to: wallet } }),
  ]);
  return [...sent, ...received];
}
