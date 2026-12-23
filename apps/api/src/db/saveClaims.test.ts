import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Address, type Hash } from "viem";
import { createDb } from "./client.ts";
import { migrateOnce } from "./migrateOnce.ts";
import { CLAIM_IN_FLIGHT_SECONDS, Repos } from "./repos.ts";

/**
 * Against a real Postgres, because the property under test is Postgres's: a
 * primary key admits one row however many inserts race for it. Skipped unless
 * STAQ_TEST_DATABASE_URL is set, so `node --test` stays runnable anywhere.
 *
 *   docker compose -f infra/docker-compose.yml up -d
 *   STAQ_TEST_DATABASE_URL=postgres://staq:staq_local_dev@localhost:5434/staq node --test ...
 */
const url = process.env.STAQ_TEST_DATABASE_URL;
const WALLET = getAddress("0x2222222222222222222222222222222222222222");

function freshSource(): Hash {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `0x${Buffer.from(bytes).toString("hex")}` as Hash;
}

test("concurrent workers on one source transaction: exactly one wins", { skip: !url }, async () => {
  const db = createDb(url!);
  try {
    await migrateOnce(db);
    const repos = new Repos(db);
    const sourceTx = freshSource();

    const workers = Array.from({ length: 8 }, (_, index) =>
      repos.claimSave({ chainId: 8453, sourceTx, wallet: WALLET, claimant: String(index).repeat(32) })
    );
    const outcomes = await Promise.all(workers);

    assert.equal(outcomes.filter((outcome) => outcome === "won").length, 1);
    assert.equal(outcomes.filter((outcome) => outcome === "taken").length, 7);
  } finally {
    await db.end();
  }
});

test("the winner retrying is still the winner; anyone else is not", { skip: !url }, async () => {
  const db = createDb(url!);
  try {
    await migrateOnce(db);
    const repos = new Repos(db);
    const sourceTx = freshSource();
    const claim = { chainId: 8453, sourceTx, wallet: WALLET, claimant: "a".repeat(32) };

    assert.equal(await repos.claimSave(claim), "won");
    assert.equal(await repos.claimSave(claim), "won");
    assert.equal(await repos.claimSave({ ...claim, claimant: "b".repeat(32) }), "taken");
    assert.equal(
      await repos.claimSave({ ...claim, sourceTx: sourceTx.toUpperCase().replace("0X", "0x") as Hash }),
      "won",
      "case does not make a second transaction"
    );
  } finally {
    await db.end();
  }
});

test("settledSources reports a claim in flight, in any case", { skip: !url }, async () => {
  const db = createDb(url!);
  try {
    await migrateOnce(db);
    const repos = new Repos(db);
    const claimedTx = freshSource();
    const openTx = freshSource();
    await repos.claimSave({ chainId: 8453, sourceTx: claimedTx, wallet: WALLET, claimant: "a".repeat(32) });

    const found = await repos.settledSources(8453, WALLET, [claimedTx.toUpperCase().replace("0X", "0x") as Hash, openTx]);
    assert.deepEqual([...found], [claimedTx.toLowerCase()]);
    assert.equal((await repos.settledSources(8453, WALLET, [])).size, 0);
  } finally {
    await db.end();
  }
});

test("only confirmed saves count as saved, and one transfer confirms one save", { skip: !url }, async () => {
  const db = createDb(url!);
  try {
    await migrateOnce(db);
    const repos = new Repos(db);
    const wallet = getAddress(`0x${Buffer.from(crypto.getRandomValues(new Uint8Array(20))).toString("hex")}`);
    const [a, b, c] = [freshSource(), freshSource(), freshSource()];
    for (const source of [a, b, c]) {
      await repos.claimSave({ chainId: 8453, sourceTx: source, wallet, claimant: "a".repeat(32) });
    }
    const saveTx = freshSource();

    assert.equal((await repos.savedTotals(wallet)).usdMicros, 0n, "claimed is not saved");
    assert.equal(await repos.confirmSave({ chainId: 8453, sourceTx: a, wallet, saveTx, usdMicros: 500_000n }), true);
    assert.equal(await repos.confirmSave({ chainId: 8453, sourceTx: a, wallet, saveTx, usdMicros: 500_000n }), true, "idempotent");
    assert.equal(await repos.confirmSave({ chainId: 8453, sourceTx: b, wallet, saveTx, usdMicros: 500_000n }), false, "reused transfer");
    assert.equal(
      await repos.confirmSave({ chainId: 8453, sourceTx: c, wallet: WALLET, saveTx: freshSource(), usdMicros: 1n }),
      false,
      "another wallet's claim"
    );

    assert.equal(
      await repos.claimSave({ chainId: 8453, sourceTx: a, wallet, claimant: "a".repeat(32) }),
      "taken",
      "a confirmed save cannot be claimed again, even by its holder"
    );
    assert.equal(
      await repos.claimSave({ chainId: 8453, sourceTx: b, wallet, claimant: "a".repeat(32) }),
      "won",
      "an unconfirmed one, such as a blocked transfer, still can"
    );

    const totals = await repos.savedTotals(wallet);
    assert.equal(totals.usdMicros, 500_000n);
    assert.deepEqual([...totals.sources], [a.toLowerCase()]);
  } finally {
    await db.end();
  }
});

test("an old claim that never saved is open again, unless it confirmed or carried a stocks buy", { skip: !url }, async () => {
  const db = createDb(url!);
  try {
    await migrateOnce(db);
    const repos = new Repos(db);
    const [stuck, confirmed, withBuy] = [freshSource(), freshSource(), freshSource()];
    for (const sourceTx of [stuck, confirmed, withBuy]) {
      await repos.claimSave({ chainId: 8453, sourceTx, wallet: WALLET, claimant: "a".repeat(32) });
    }
    await repos.confirmSave({ chainId: 8453, sourceTx: confirmed, wallet: WALLET, saveTx: freshSource(), usdMicros: 1n });
    await repos.upsertQuote({ ref: freshSource(), wallet: WALLET, chainId: 8453, sourceTx: withBuy, decision: "allocate" });
    await db`UPDATE quotes SET index_buy = 5 WHERE source_tx = ${withBuy}`;
    await db`UPDATE save_claims SET created_at = now() - make_interval(secs => ${CLAIM_IN_FLIGHT_SECONDS + 1})
      WHERE source_tx IN ${db([stuck, confirmed, withBuy])}`;

    const settled = await repos.settledSources(8453, WALLET, [stuck, confirmed, withBuy]);
    assert.deepEqual([...settled].sort(), [confirmed, withBuy].sort());

    const newRun = (sourceTx: Hash) =>
      repos.claimSave({ chainId: 8453, sourceTx, wallet: WALLET, claimant: "b".repeat(32) });
    assert.deepEqual(await Promise.all([stuck, confirmed, withBuy].map(newRun)), ["won", "taken", "taken"]);
    assert.equal(
      await repos.claimSave({ chainId: 8453, sourceTx: stuck, wallet: WALLET, claimant: "c".repeat(32) }),
      "taken",
      "the takeover starts a fresh claim"
    );
  } finally {
    await db.end();
  }
});

test("a stored skip gives way only when retrying can help, and an allocation never does", { skip: !url }, async () => {
  const db = createDb(url!);
  try {
    await migrateOnce(db);
    const repos = new Repos(db);
    const stranger = getAddress("0x9999999999999999999999999999999999999999");
    const allocate = (ref: Hash, wallet: Address, amount: bigint) =>
      repos.upsertQuote({ ref, wallet, chainId: 8453, sourceTx: ref, decision: "allocate", amount });
    const skipped = (ref: Hash, wallet: Address, skipReason: string) =>
      repos.upsertQuote({ ref, wallet, chainId: 8453, sourceTx: ref, decision: "skip", skipReason });

    const pendingTrade = freshSource();
    await skipped(pendingTrade, WALLET, "tx_pending");
    assert.equal((await allocate(pendingTrade, WALLET, 7n)).amount, 7n);
    assert.equal((await allocate(pendingTrade, WALLET, 8n)).amount, 7n);
    assert.equal((await skipped(pendingTrade, WALLET, "tx_pending")).decision, "allocate");

    const pausedTrade = freshSource();
    await skipped(pausedTrade, WALLET, "disabled");
    assert.equal((await allocate(pausedTrade, WALLET, 7n)).skipReason, "disabled");
    assert.equal((await skipped(pausedTrade, stranger, "no_rule")).skipReason, "disabled");

    const poisoned = freshSource();
    await skipped(poisoned, stranger, "no_rule");
    assert.equal((await allocate(poisoned, WALLET, 7n)).amount, 7n);
  } finally {
    await db.end();
  }
});

test("trades skipped for good are settled, and trades that could still save are not", { skip: !url }, async () => {
  const db = createDb(url!);
  try {
    await migrateOnce(db);
    const repos = new Repos(db);
    const [dust, broke] = [freshSource(), freshSource()];
    for (const [sourceTx, skipReason] of [[dust, "dust"], [broke, "insufficient_balance"]] as const) {
      await repos.upsertQuote({ ref: sourceTx, wallet: WALLET, chainId: 8453, sourceTx, decision: "skip", skipReason });
    }
    assert.deepEqual([...(await repos.settledSources(8453, WALLET, [dust, broke]))], [dust]);
  } finally {
    await db.end();
  }
});

test("a transfer that isn't the wallet's own, or that another wallet saved from, is not looked at again", { skip: !url }, async () => {
  const db = createDb(url!);
  try {
    await migrateOnce(db);
    const repos = new Repos(db);
    const stranger = getAddress("0x9999999999999999999999999999999999999999");
    const [incoming, savedByOther, skippedByOther] = [freshSource(), freshSource(), freshSource()];
    const quote = { chainId: 8453 } as const;
    await repos.upsertQuote({ ...quote, ref: incoming, wallet: WALLET, sourceTx: incoming, decision: "skip", skipReason: "not_wallet_tx" });
    await repos.upsertQuote({ ...quote, ref: savedByOther, wallet: stranger, sourceTx: savedByOther, decision: "allocate" });
    await repos.upsertQuote({ ...quote, ref: skippedByOther, wallet: stranger, sourceTx: skippedByOther, decision: "skip", skipReason: "dust" });
    const settled = await repos.settledSources(8453, WALLET, [incoming, savedByOther, skippedByOther]);
    assert.deepEqual([...settled].sort(), [incoming, savedByOther].sort());
  } finally {
    await db.end();
  }
});
