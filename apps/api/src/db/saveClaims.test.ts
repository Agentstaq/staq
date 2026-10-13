import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Hash } from "viem";
import { createDb, migrate } from "./client.ts";
import { Repos } from "./repos.ts";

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
    await migrate(db);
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
    await migrate(db);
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

test("claimedSources reports exactly the claimed transactions, in any case", { skip: !url }, async () => {
  const db = createDb(url!);
  try {
    await migrate(db);
    const repos = new Repos(db);
    const claimedTx = freshSource();
    const openTx = freshSource();
    await repos.claimSave({ chainId: 8453, sourceTx: claimedTx, wallet: WALLET, claimant: "a".repeat(32) });

    const found = await repos.claimedSources(8453, [claimedTx.toUpperCase().replace("0X", "0x") as Hash, openTx]);
    assert.deepEqual([...found], [claimedTx.toLowerCase()]);
    assert.equal((await repos.claimedSources(8453, [])).size, 0);
  } finally {
    await db.end();
  }
});

test("only confirmed saves count as saved, and one transfer confirms one save", { skip: !url }, async () => {
  const db = createDb(url!);
  try {
    await migrate(db);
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
