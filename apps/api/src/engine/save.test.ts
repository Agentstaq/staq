import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Hash } from "viem";
import { takeSave, type RoutedQuote, type SaveDeps } from "./save.ts";

const WALLET = getAddress("0x2222222222222222222222222222222222222222");
const RESERVE = getAddress("0x3333333333333333333333333333333333333333");
const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const SOURCE = `0x${"ab".repeat(32)}` as Hash;
const REF = `0x${"cd".repeat(32)}` as Hash;

const allocate: RoutedQuote = {
  decision: "allocate",
  ref: REF,
  token: USDC,
  amount: 500_000n,
  valueUsdMicros: 5_000_000n as never,
  allocUsdMicros: 500_000n as never,
  txType: "buy",
  priceSources: ["test"],
  ruleVersion: 3,
  to: RESERVE,
};

/** One in-memory claim table with the same semantics as the primary key. */
function makeDeps(answer: RoutedQuote) {
  const claims = new Map<string, string>();
  let quotes = 0;
  const deps: SaveDeps = {
    chainId: 8453,
    async quote() {
      quotes += 1;
      return answer;
    },
    async claimSave({ chainId, sourceTx, claimant }) {
      const key = `${chainId}:${sourceTx.toLowerCase()}`;
      const held = claims.get(key);
      if (held === undefined) {
        claims.set(key, claimant);
        return "won";
      }
      return held === claimant ? "won" : "taken";
    },
  };
  return { deps, claims, quoteCount: () => quotes };
}

test("an allocation is quoted and claimed in one step", async () => {
  const { deps, claims } = makeDeps(allocate);
  const outcome = await takeSave({ wallet: WALLET, sourceTxHash: SOURCE, claimant: "a".repeat(32) }, deps);

  assert.equal(outcome.kind, "claimed");
  if (outcome.kind !== "claimed") return;
  assert.equal(outcome.quote.decision, "allocate");
  assert.equal(claims.size, 1);
});

test("a skip claims nothing, so it blocks nobody later", async () => {
  const skip: RoutedQuote = { decision: "skip", ref: REF, reason: "not_deployed" };
  const { deps, claims } = makeDeps(skip);
  const outcome = await takeSave({ wallet: WALLET, sourceTxHash: SOURCE, claimant: "a".repeat(32) }, deps);

  assert.equal(outcome.kind, "skip");
  assert.equal(claims.size, 0);
});

test("two workers on one trade: one transfers, the other is told to stop", async () => {
  const { deps } = makeDeps(allocate);
  const [first, second] = await Promise.all([
    takeSave({ wallet: WALLET, sourceTxHash: SOURCE, claimant: "a".repeat(32) }, deps),
    takeSave({ wallet: WALLET, sourceTxHash: SOURCE, claimant: "b".repeat(32) }, deps),
  ]);

  assert.deepEqual([first.kind, second.kind].sort(), ["claimed", "taken"]);
});

test("the holder retrying after a dropped response is still the holder", async () => {
  const { deps } = makeDeps(allocate);
  const request = { wallet: WALLET, sourceTxHash: SOURCE, claimant: "a".repeat(32) };

  assert.equal((await takeSave(request, deps)).kind, "claimed");
  assert.equal((await takeSave(request, deps)).kind, "claimed");
});
