import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Hash } from "viem";
import { chainRecentTxs, HISTORY_TOKENS, LOG_CHUNK_BLOCKS, MAX_HISTORY_BLOCKS, type LogClient } from "./history.ts";

const WALLET = getAddress("0x2222222222222222222222222222222222222222");
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hash;

function fakeClient(head: bigint, logs: { tx: Hash; block: bigint; dir: "from" | "to" }[]) {
  const ranges: [bigint, bigint][] = [];
  const client: LogClient = {
    getBlockNumber: async () => head,
    getLogs: async ({ address, args, fromBlock, toBlock }) => {
      assert.deepEqual(address, [...HISTORY_TOKENS], "names the tokens, or publicnode refuses");
      if (args.from) ranges.push([fromBlock, toBlock]);
      assert.ok(toBlock - fromBlock + 1n <= LOG_CHUNK_BLOCKS, "never asks for more than one chunk");
      return logs
        .filter((log) => (args.from ? log.dir === "from" : log.dir === "to"))
        .filter((log) => log.block >= fromBlock && log.block <= toBlock)
        .map((log) => ({ transactionHash: log.tx, blockNumber: log.block }));
    },
  };
  return { client, ranges };
}

test("trades in both directions are found, once each, newest first", async () => {
  const { client } = fakeClient(10_000n, [
    { tx: hash(1), block: 9_000n, dir: "from" },
    { tx: hash(1), block: 9_000n, dir: "to" }, // a swap: both legs, one transaction
    { tx: hash(2), block: 9_900n, dir: "to" },
  ]);
  const found = await chainRecentTxs(client, WALLET, 0n, 100_000n);
  assert.deepEqual(found.map((tx) => tx.txHash), [hash(2), hash(1)]);
});

test("the window follows since, in chunks that tile it with no gap", async () => {
  // 30 minutes is 900 blocks, plus a 150-block margin.
  const { client, ranges } = fakeClient(10_000n, []);
  await chainRecentTxs(client, WALLET, 100_000n - 1_800n, 100_000n);
  assert.equal(ranges[0]![0], 10_000n - 1_050n);
  assert.equal(ranges.at(-1)![1], 10_000n);
  for (let i = 1; i < ranges.length; i++) assert.equal(ranges[i]![0], ranges[i - 1]![1] + 1n);
});

test("however old since is, the read stops at the cap", async () => {
  const { client, ranges } = fakeClient(1_000_000n, [{ tx: hash(1), block: 900_000n, dir: "from" }]);
  const found = await chainRecentTxs(client, WALLET, 0n, 10_000_000n);
  assert.equal(ranges[0]![0], 1_000_000n - MAX_HISTORY_BLOCKS);
  assert.equal(found.length, 0, "a trade older than the cap is not read");
});

test("the cap covers a 3-hour catch-up with slack, inside publicnode's recent window", () => {
  // 3 hours is 5,400 blocks; publicnode refuses older than about 10,000.
  assert.ok(MAX_HISTORY_BLOCKS >= 5_400n + 1_800n);
  assert.ok(MAX_HISTORY_BLOCKS <= 10_000n);
});
