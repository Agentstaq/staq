import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Hash } from "viem";
import { findPending, MAX_CANDIDATES, MAX_LOOKBACK_SECONDS, type PendingDeps } from "./pending.ts";
import type { RoutedQuote } from "./save.ts";

const WALLET = getAddress("0x2222222222222222222222222222222222222222");
const RESERVE = getAddress("0x3333333333333333333333333333333333333333");
const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const NOW = 2_000_000_000n;

const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hash;

function allocate(txType: "buy" | "sell" | "send"): RoutedQuote {
  return {
    decision: "allocate",
    ref: hash(999),
    token: USDC,
    amount: 500_000n,
    valueUsdMicros: 1_000_000n as never,
    allocUsdMicros: 500_000n as never,
    txType,
    priceSources: [],
    ruleVersion: 3,
    to: RESERVE,
  };
}

function deps(overrides: Partial<PendingDeps> & { quotes?: Map<string, RoutedQuote> } = {}) {
  const asked: string[] = [];
  const base: PendingDeps = {
    recentTxs: async () => [],
    ruleSince: async () => NOW - 3600n,
    settled: async () => new Set(),
    savedOnChain: async () => false,
    quote: async ({ txHash }) => {
      asked.push(txHash);
      return overrides.quotes?.get(txHash) ?? allocate("buy");
    },
  };
  return { deps: { ...base, ...overrides }, asked };
}

test("unsaved trades since the rule was signed are returned, oldest first", async () => {
  const { deps: d } = deps({
    recentTxs: async () => [
      { txHash: hash(2), timestamp: NOW - 60n, sentByWallet: true },
      { txHash: hash(1), timestamp: NOW - 120n, sentByWallet: true },
    ],
  });
  const pending = await findPending({ wallet: WALLET, since: 0n, now: NOW }, d);
  assert.deepEqual(pending.map((p) => p.sourceTxHash), [hash(1), hash(2)]);
});

test("nothing from before the rule in force was signed is ever saved", async () => {
  const { deps: d, asked } = deps({
    ruleSince: async () => NOW - 100n,
    recentTxs: async () => [
      { txHash: hash(1), timestamp: NOW - 50n, sentByWallet: true },
      { txHash: hash(2), timestamp: NOW - 500n, sentByWallet: true },
    ],
  });
  const pending = await findPending({ wallet: WALLET, since: 0n, now: NOW }, d);
  assert.deepEqual(pending.map((p) => p.sourceTxHash), [hash(1)]);
  assert.deepEqual(asked, [hash(1)], "the older trade is not even quoted");
});

test("the caller's since and the one-day floor both bound the window", async () => {
  const { deps: d } = deps({
    ruleSince: async () => 0n,
    recentTxs: async () => [
      { txHash: hash(1), timestamp: NOW - 10n, sentByWallet: true },
      { txHash: hash(2), timestamp: NOW - 1_000n, sentByWallet: true },
      { txHash: hash(3), timestamp: NOW - MAX_LOOKBACK_SECONDS - 1n, sentByWallet: true },
    ],
  });
  assert.deepEqual(
    (await findPending({ wallet: WALLET, since: NOW - 500n, now: NOW }, d)).map((p) => p.sourceTxHash),
    [hash(1)]
  );
  assert.deepEqual(
    (await findPending({ wallet: WALLET, since: 0n, now: NOW }, d)).map((p) => p.sourceTxHash),
    [hash(2), hash(1)]
  );
});

test("a paused or missing rule finds nothing", async () => {
  const { deps: d, asked } = deps({
    ruleSince: async () => undefined,
    recentTxs: async () => [{ txHash: hash(1), timestamp: NOW, sentByWallet: true }],
  });
  assert.deepEqual(await findPending({ wallet: WALLET, since: 0n, now: NOW }, d), []);
  assert.equal(asked.length, 0);
});

test("settled trades and skips are left out, and sends the rule covers are kept", async () => {
  const quotes = new Map<string, RoutedQuote>([
    [hash(2), { decision: "skip", ref: hash(2), reason: "staq_tx" }],
    [hash(3), allocate("send")],
    [hash(4), allocate("sell")],
  ]);
  const { deps: d, asked } = deps({
    quotes,
    settled: async () => new Set([hash(1)]),
    recentTxs: async () => [1, 2, 3, 4].map((n) => ({ txHash: hash(n), timestamp: NOW - BigInt(n), sentByWallet: true })),
  });
  const pending = await findPending({ wallet: WALLET, since: 0n, now: NOW }, d);
  assert.deepEqual(pending.map((p) => p.sourceTxHash), [hash(4), hash(3)]);
  assert.ok(!asked.includes(hash(1)), "a settled trade is not re-quoted");
});

test("one transaction with several transfers is one candidate, and the list is capped", async () => {
  const many = Array.from({ length: 30 }, (_, n) => ({ txHash: hash(n + 1), timestamp: NOW - BigInt(n), sentByWallet: true }));
  const { deps: d, asked } = deps({ recentTxs: async () => [many[0]!, many[0]!, ...many] });
  const pending = await findPending({ wallet: WALLET, since: 0n, now: NOW }, d);
  assert.equal(pending.length, MAX_CANDIDATES);
  assert.equal(new Set(asked).size, asked.length, "no transaction quoted twice");
});

test("a trade whose quote fails is skipped for now, and the rest still come back", async () => {
  const failures: string[] = [];
  const { deps: d } = deps({
    recentTxs: async () => [1, 2, 3].map((n) => ({ txHash: hash(n), timestamp: NOW - BigInt(n), sentByWallet: true })),
    quote: async ({ txHash }) => {
      if (txHash === hash(2)) throw new Error("rpc hiccup");
      return allocate("buy");
    },
    onQuoteError: (txHash) => failures.push(txHash),
  });
  const pending = await findPending({ wallet: WALLET, since: 0n, now: NOW }, d);
  assert.deepEqual(pending.map((p) => p.sourceTxHash), [hash(3), hash(1)]);
  assert.deepEqual(failures, [hash(2)]);
});

test("a trade the hub already saved is left out even when no confirm ever arrived", async () => {
  const { deps: d } = deps({
    recentTxs: async () => [{ txHash: hash(1), timestamp: NOW - 1n, sentByWallet: true }],
    savedOnChain: async () => true,
  });
  assert.deepEqual(await findPending({ wallet: WALLET, since: 0n, now: NOW }, d), []);
});

test("a trade is held back while the hub cannot say whether it was saved", async () => {
  const { deps: d } = deps({
    recentTxs: async () => [{ txHash: hash(1), timestamp: NOW - 1n, sentByWallet: true }],
    savedOnChain: async () => {
      throw new Error("rpc down");
    },
  });
  assert.deepEqual(await findPending({ wallet: WALLET, since: 0n, now: NOW }, d), []);
});

test("settled trades do not use up the places older missed trades need", async () => {
  const newest = Array.from({ length: MAX_CANDIDATES }, (_, n) => hash(n + 1));
  const missed = hash(500);
  const { deps: d } = deps({
    settled: async () => new Set(newest),
    recentTxs: async () => [...newest, missed].map((txHash, n) => ({ txHash, timestamp: NOW - BigInt(n), sentByWallet: true })),
  });
  const pending = await findPending({ wallet: WALLET, since: 0n, now: NOW }, d);
  assert.deepEqual(pending.map((p) => p.sourceTxHash), [missed]);
});

test("a flood of incoming transfers never hides a trade the wallet made", async () => {
  const incoming = Array.from({ length: MAX_CANDIDATES * 4 }, (_, n) => ({
    txHash: hash(n + 1),
    timestamp: NOW - BigInt(n),
    sentByWallet: false,
  }));
  const missed = { txHash: hash(500), timestamp: NOW - 900n, sentByWallet: true };
  const quotes = new Map<string, RoutedQuote>(
    incoming.map(({ txHash }) => [txHash, { decision: "skip", ref: txHash, reason: "not_wallet_tx" }])
  );
  const { deps: d, asked } = deps({ quotes, recentTxs: async () => [...incoming, missed] });
  const pending = await findPending({ wallet: WALLET, since: 0n, now: NOW }, d);
  assert.deepEqual(pending.map((p) => p.sourceTxHash), [missed.txHash]);
  assert.equal(asked.length, MAX_CANDIDATES);
});
