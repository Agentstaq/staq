import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Hash } from "viem";
import {
  chainRecentTxs,
  HISTORY_TOKENS,
  MAX_HISTORY_SECONDS,
  LOG_CHUNK_BLOCKS,
  MAX_LOG_READS,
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
  let asked = 0;
  const client: LogClient = {
    getBlock: async (args) => {
      const number = args?.blockNumber ?? HEAD;
      return { number, timestamp: NOW - (HEAD - number) / options.blocksPerSecond };
    },
    getLogs: async ({ address, args, fromBlock, toBlock }) => {
      assert.deepEqual(address, [...HISTORY_TOKENS], "names the tokens, or publicnode refuses");
      asked += 1;
      const size = toBlock - fromBlock + 1n;
      assert.ok(size <= LOG_CHUNK_BLOCKS[0]!);
      if (options.providerLimit !== undefined && size > options.providerLimit) throw new Error("range too wide");
      if (options.prunedBelow !== undefined && fromBlock < options.prunedBelow) throw new Error("pruned");
      if (args.from) ranges.push([fromBlock, toBlock]);
      return (options.logs ?? [])
        .filter((log) => (args.from ? log.dir === "from" : log.dir === "to"))
        .filter((log) => log.block >= fromBlock && log.block <= toBlock)
        .map((log) => ({ transactionHash: log.tx, blockNumber: log.block, args: { value: log.value ?? 5n } }));
    },
  };
  return { client, ranges, asked: () => asked };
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
    assert.deepEqual(found, [{ txHash: hash(1), timestamp: NOW - 7_200n, sentByWallet: true }]);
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
  const { client } = fakeClient({ blocksPerSecond: 5n, providerLimit: LOG_CHUNK_BLOCKS.at(-1)! - 1n });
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

for (const [providerLimit, coversTheDay] of [[10_000n, true], [2_000n, false], [500n, false]] as const) {
  test(`a node that allows ${providerLimit} blocks is asked a bounded number of times, newest blocks first`, async () => {
    const { client, ranges, asked } = fakeClient({ blocksPerSecond: 5n, providerLimit });
    await chainRecentTxs(client, WALLET, NOW - MAX_HISTORY_SECONDS);
    assert.ok(asked() <= MAX_LOG_READS * 2, String(asked()));
    assert.equal(ranges[0]![1], HEAD);
    assert.equal(ranges.at(-1)![0] <= HEAD - MAX_HISTORY_SECONDS * 5n, coversTheDay);
  });
}

test("a node that is busy is not asked again in smaller pieces", async () => {
  const { client, asked } = fakeClient({ blocksPerSecond: 5n });
  let calls = 0;
  const busy: LogClient = {
    ...client,
    getLogs: async (args) => {
      calls += 1;
      if (calls > 2) throw Object.assign(new Error("Too Many Requests"), { name: "HttpRequestError", status: 429 });
      return client.getLogs(args);
    },
  };
  await chainRecentTxs(busy, WALLET, NOW - MAX_HISTORY_SECONDS);
  assert.deepEqual([asked(), calls], [2, 4]);
});

test("a trade is marked as sent by the wallet when any of its transfers left the wallet", async () => {
  const { client } = fakeClient({
    blocksPerSecond: 5n,
    logs: [
      { tx: hash(1), block: HEAD - 20n, dir: "to" },
      { tx: hash(2), block: HEAD - 10n, dir: "from" },
      { tx: hash(2), block: HEAD - 10n, dir: "to" },
    ],
  });
  const found = await chainRecentTxs(client, WALLET, NOW - 3_600n);
  assert.deepEqual(found.map((tx) => tx.sentByWallet), [true, false]);
});
