import { TOKENS } from "@staq/chains";
import { parseAbiItem, type Address, type Hash } from "viem";
import type { WalletTx } from "./pending.ts";

export const LOG_CHUNK_BLOCKS: readonly bigint[] = [50_000n, 10_000n, 2_000n, 1_000n, 500n];
export const MAX_LOG_READS = 60;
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

  const found = new Map<string, { block: bigint; sentByWallet: boolean }>();
  const oldest = headBlock - span;
  let size = 0;
  let to = headBlock;
  for (let reads = 0; to >= oldest && reads < MAX_LOG_READS; reads += 1) {
    const chunk = LOG_CHUNK_BLOCKS[size]!;
    const from = to - oldest + 1n > chunk ? to - chunk + 1n : oldest;
    let transfers: Transfers;
    try {
      transfers = await transfersOf(client, wallet, from, to);
    } catch (error) {
      if (!nodeIsBusy(error) && size < LOG_CHUNK_BLOCKS.length - 1) {
        size += 1;
        continue;
      }
      if (to === headBlock) throw error;
      break;
    }
    for (const sentByWallet of [false, true]) {
      for (const log of sentByWallet ? transfers.sent : transfers.received) {
        if (log.transactionHash === null || log.blockNumber === null || log.args.value === 0n) continue;
        const txHash = log.transactionHash.toLowerCase();
        found.set(txHash, { block: log.blockNumber, sentByWallet });
      }
    }
    to = from - 1n;
  }

  return [...found.entries()]
    .sort(([, a], [, b]) => (a.block > b.block ? -1 : a.block < b.block ? 1 : 0))
    .map(([txHash, { block, sentByWallet }]) => ({
      txHash: txHash as Hash,
      timestamp: head.timestamp - ((headBlock - block) * paceSeconds) / paceBlocks,
      sentByWallet,
    }));
}

function nodeIsBusy(error: unknown): boolean {
  const { name, status } = (error ?? {}) as { name?: string; status?: number };
  return name === "TimeoutError" || (name === "HttpRequestError" && status !== 400 && status !== 413);
}

interface Transfers {
  readonly sent: TransferLog[];
  readonly received: TransferLog[];
}

async function transfersOf(client: LogClient, wallet: Address, fromBlock: bigint, toBlock: bigint): Promise<Transfers> {
  const query = { address: [...HISTORY_TOKENS], event: transferEvent, fromBlock, toBlock };
  const [sent, received] = await Promise.all([
    client.getLogs({ ...query, args: { from: wallet } }),
    client.getLogs({ ...query, args: { to: wallet } }),
  ]);
  return { sent, received };
}
