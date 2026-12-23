import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Hash } from "viem";
import {
  chainRecentTxs,
  HISTORY_TOKENS,
  MAX_HISTORY_SECONDS,
  MAX_LOG_CHUNK_BLOCKS,
  MIN_LOG_CHUNK_BLOCKS,
  type LogClient,
} from "./history.ts";

const WALLET = getAddress("0x2222222222222222222222222222222222222222");
const HEAD = 70_000_000n;
const NOW = 1_800_000_000n;
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hash;

interface FakeLog {
  tx: Hash;
  block: bigint;
  dir: "from" | "to";
  value?: bigint;
}

function fakeClient(options: { blocksPerSecond: bigint; logs?: FakeLog[]; providerLimit?: bigint; prunedBelow?: bigint }) {
  const ranges: [bigint, bigint][] = [];
  const client: LogClient = {
    getBlock: async (args) => {
      const number = args?.blockNumber ?? HEAD;
      return { number, timestamp: NOW - (HEAD - number) / options.blocksPerSecond };
    },
    getLogs: async ({ address, args, fromBlock, toBlock }) => {
      assert.deepEqual(address, [...HISTORY_TOKENS], "names the tokens, or publicnode refuses");
      const size = toBlock - fromBlock + 1n;
      assert.ok(size <= MAX_LOG_CHUNK_BLOCKS);
      if (options.providerLimit !== undefined && size > options.providerLimit) throw new Error("range too wide");
      if (options.prunedBelow !== undefined && fromBlock < options.prunedBelow) throw new Error("pruned");
      if (args.from) ranges.push([fromBlock, toBlock]);
      return (options.logs ?? [])
        .filter((log) => (args.from ? log.dir === "from" : log.dir === "to"))
        .filter((log) => log.block >= fromBlock && log.block <= toBlock)
        .map((log) => ({ transactionHash: log.tx, blockNumber: log.block, args: { value: log.value ?? 5n } }));
    },
  };
  return { client, ranges };
}

test("trades in both directions are found, once each, newest first", async () => {
  const { client } = fakeClient({
    blocksPerSecond: 5n,
    logs: [
      { tx: hash(1), block: HEAD - 1_000n, dir: "from" },
      { tx: hash(1), block: HEAD - 1_000n, dir: "to" },
      { tx: hash(2), block: HEAD - 100n, dir: "to" },
    ],
  });
  const found = await chainRecentTxs(client, WALLET, NOW - 3_600n);
  assert.deepEqual(found.map((tx) => tx.txHash), [hash(2), hash(1)]);
});

for (const blocksPerSecond of [1n, 5n, 20n]) {
  test(`a trade two hours old is found and dated correctly at ${blocksPerSecond} blocks a second`, async () => {
    const block = HEAD - 7_200n * blocksPerSecond;
    const { client } = fakeClient({ blocksPerSecond, logs: [{ tx: hash(1), block, dir: "from" }] });
    const found = await chainRecentTxs(client, WALLET, NOW - 10_800n);
    assert.deepEqual(found, [{ txHash: hash(1), timestamp: NOW - 7_200n }]);
  });
}

test("the window is read in chunks that tile it with no gap", async () => {
  const { client, ranges } = fakeClient({ blocksPerSecond: 5n });
  await chainRecentTxs(client, WALLET, NOW - MAX_HISTORY_SECONDS);
  assert.ok(ranges.at(-1)![0] <= HEAD - MAX_HISTORY_SECONDS * 5n);
  assert.equal(ranges[0]![1], HEAD);
  for (let i = 1; i < ranges.length; i++) assert.equal(ranges[i]![1], ranges[i - 1]![0] - 1n);
});

test("however old since is, the read stops at a day", async () => {
  const { client, ranges } = fakeClient({ blocksPerSecond: 5n });
  await chainRecentTxs(client, WALLET, 0n);
  assert.ok(ranges.at(-1)![0] >= HEAD - (MAX_HISTORY_SECONDS + 600n) * 5n);
});

test("a provider that allows only narrow ranges still gets the whole window read", async () => {
  const block = HEAD - 20_000n;
  const { client, ranges } = fakeClient({
    blocksPerSecond: 5n,
    providerLimit: 1_000n,
    logs: [{ tx: hash(1), block, dir: "from" }],
  });
  const found = await chainRecentTxs(client, WALLET, NOW - 7_200n);
  assert.deepEqual(found.map((tx) => tx.txHash), [hash(1)]);
  for (let i = 1; i < ranges.length; i++) assert.equal(ranges[i]![1], ranges[i - 1]![0] - 1n);
});

test("a provider that answers nothing fails the read instead of reporting no trades", async () => {
  const { client } = fakeClient({ blocksPerSecond: 5n, providerLimit: MIN_LOG_CHUNK_BLOCKS - 1n });
  await assert.rejects(chainRecentTxs(client, WALLET, NOW - 3_600n));
});

test("zero-value transfers forged to poison the wallet's history are ignored", async () => {
  const { client } = fakeClient({
    blocksPerSecond: 5n,
    logs: [{ tx: hash(1), block: HEAD - 10n, dir: "from", value: 0n }],
  });
  assert.deepEqual(await chainRecentTxs(client, WALLET, NOW - 3_600n), []);
});

test("a provider that dropped its older blocks still yields the recent trades", async () => {
  const { client } = fakeClient({
    blocksPerSecond: 5n,
    prunedBelow: HEAD - 10_000n,
    logs: [{ tx: hash(1), block: HEAD - 5_000n, dir: "from" }],
  });
  const found = await chainRecentTxs(client, WALLET, NOW - MAX_HISTORY_SECONDS);
  assert.deepEqual(found.map((tx) => tx.txHash), [hash(1)]);
});
