import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, DRY_RUN_SCHEMA, giveUp, holdLock, migrate } from "./db.ts";
import { handleMention } from "./handle.ts";
import { XError, type Mention, type X } from "./x.ts";
import type { ReplyInput } from "./writer.ts";

/**
 * Against a real Postgres, skipped unless XBOT_TEST_DATABASE_URL is set:
 *
 *   XBOT_TEST_DATABASE_URL=postgres://staq:staq_local_dev@localhost:5434/xbot_test pnpm test
 *
 * The database is wiped first, so never point this at the bot's real one.
 */
const url = process.env.XBOT_TEST_DATABASE_URL;

const mention = (id: string, user: string, text = "based"): Mention => ({
  id,
  text,
  author: { id: `u${user}`, username: user, name: user, description: "", profileImageUrl: undefined, verified: false },
});

async function setup() {
  const db = createDb(url!);
  await db`DROP TABLE IF EXISTS passes, seen_tweets`;
  await db`DROP SEQUENCE IF EXISTS pass_seq`;
  await migrate(db);
  await migrate(db); // runs twice without error
  const outDir = await mkdtemp(join(tmpdir(), "xbot-"));
  const rendered: number[] = [];
  const posted: string[] = [];
  const deps = {
    db,
    outDir,
    log: () => {},
    bot: { id: "9000", username: "staqxyz" },
    asked: [] as ReplyInput[],
    writer: {
      write: async (input: ReplyInput) => (deps.asked.push(input), { text: "stacking on Base.", source: "example" as const }),
      fallback: () => "",
    },
    renderer: {
      render: async (d: { passNo: number }) => (rendered.push(d.passNo), Buffer.from("png")),
      close: async () => {},
    },
  };
  return { db, outDir, rendered, posted, deps };
}

test("passes are numbered from 21 in comment order, one per account", { skip: !url }, async () => {
  const { db, outDir, rendered, deps } = await setup();
  try {
    await handleMention({ ...deps, x: undefined }, mention("100", "alice"));
    await handleMention({ ...deps, x: undefined }, mention("101", "bob", "save 25% for me"));
    assert.deepEqual(rendered, [21, 22]);

    const rows = await db`SELECT handle, pass_no, save_rule, status FROM passes ORDER BY pass_no`;
    assert.deepEqual(
      rows.map((r) => [r.handle, r.pass_no, r.save_rule, r.status]),
      [["alice", 21, 10, "rendered"], ["bob", 22, 25, "rendered"]]
    );
    assert.equal(await readFile(join(outDir, "0021-alice.txt"), "utf8"), "in reply to 100\n@alice, stacking on Base.\n");
  } finally {
    await db.end();
    await rm(outDir, { recursive: true });
  }
});

test("an account keeps its number, and is answered only once when posting", { skip: !url }, async () => {
  const { db, outDir, rendered, posted, deps } = await setup();
  const x = {
    uploadImage: async () => "media1",
    reply: async (text: string) => (posted.push(text), `r${posted.length}`),
  } as unknown as X;
  try {
    assert.equal(await handleMention({ ...deps, x }, mention("200", "carol")), "posted");
    assert.equal(await handleMention({ ...deps, x }, mention("201", "carol", "again!")), "already_has_pass");
    assert.deepEqual(rendered, [21]);
    assert.deepEqual(posted, ["@carol, stacking on Base."]);
    const [row] = await db`SELECT status, reply_tweet FROM passes WHERE handle = 'carol'`;
    assert.deepEqual([row!.status, row!.reply_tweet], ["posted", "r1"]);
    const seen = await db`SELECT tweet_id FROM seen_tweets ORDER BY tweet_id`;
    assert.deepEqual(seen.map((r) => r.tweet_id), ["200", "201"]);
  } finally {
    await db.end();
    await rm(outDir, { recursive: true });
  }
});

test("a live pass caches its Bankr wallet once alongside its first handle and issue time", { skip: !url }, async () => {
  const { db, outDir, deps } = await setup();
  let lookups = 0;
  const x = {
    uploadImage: async () => "media1",
    reply: async () => "r1",
  } as unknown as X;
  try {
    const liveDeps = {
      ...deps,
      x,
      bankrLookup: async () => {
        lookups += 1;
        return { status: "found" as const, address: "0x1234567890123456789012345678901234567890" };
      },
    };
    assert.equal(await handleMention(liveDeps, mention("300", "alice")), "posted");
    const returning = mention("301", "alice_new");
    returning.author.id = "ualice";
    assert.equal(await handleMention(liveDeps, returning), "already_has_pass");
    assert.equal(lookups, 1);
    const [row] = await db`
      SELECT handle, pass_no, issued_at, bankr_username, bankr_wallet_address,
        bankr_wallet_status, bankr_wallet_checked_at
      FROM passes WHERE x_user_id = 'ualice'`;
    assert.equal(row!.handle, "alice");
    assert.equal(Number(row!.pass_no), 21);
    assert.ok(row!.issued_at instanceof Date);
    assert.equal(row!.bankr_username, "alice");
    assert.equal(row!.bankr_wallet_address, "0x1234567890123456789012345678901234567890");
    assert.equal(row!.bankr_wallet_status, "found");
    assert.ok(row!.bankr_wallet_checked_at instanceof Date);
  } finally {
    await db.end();
    await rm(outDir, { recursive: true });
  }
});

test("repeat comments and retries never leave gaps in the numbers", { skip: !url }, async () => {
  const { db, outDir, deps } = await setup();
  try {
    await handleMention({ ...deps, x: undefined }, mention("400", "erin"));
    await handleMention({ ...deps, x: undefined }, mention("401", "erin", "again"));
    await handleMention({ ...deps, x: undefined }, mention("402", "erin", "and again"));
    await handleMention({ ...deps, x: undefined }, mention("403", "frank"));
    const rows = await db`SELECT handle, pass_no FROM passes ORDER BY pass_no`;
    assert.deepEqual(rows.map((r) => [r.handle, r.pass_no]), [["erin", 21], ["frank", 22]]);
  } finally {
    await db.end();
    await rm(outDir, { recursive: true });
  }
});

test("the post being replied to reaches the writer, marked as STAQ's or not", { skip: !url }, async () => {
  const { db, outDir, deps } = await setup();
  const parent = (authorId: string, authorUsername: string) => ({
    id: "1", text: "STAQ is live on Base", authorId, authorUsername, authorName: authorUsername, kind: "replied_to",
  });
  try {
    await handleMention({ ...deps, x: undefined }, { ...mention("500", "gina"), parent: parent("9000", "staqxyz") });
    await handleMention({ ...deps, x: undefined }, { ...mention("501", "hank"), parent: parent("77", "someoneelse") });
    await handleMention({ ...deps, x: undefined }, mention("502", "iris"));
    assert.deepEqual(deps.asked[0]!.parent, { text: "STAQ is live on Base", author: "staqxyz", ours: true, kind: "replied_to" });
    assert.equal(deps.asked[1]!.parent!.ours, false);
    assert.equal(deps.asked[2]!.parent, undefined);
    const json = JSON.parse(await readFile(join(outDir, "0021-gina.json"), "utf8"));
    assert.deepEqual(json.parent, { name: "staqxyz", handle: "staqxyz", text: "STAQ is live on Base", ours: true });
  } finally {
    await db.end();
    await rm(outDir, { recursive: true });
  }
});

test("a post X refuses leaves the mention unseen, and the retry reuses the number", { skip: !url }, async () => {
  const { db, outDir, rendered, deps } = await setup();
  let fail = true;
  const x = {
    uploadImage: async () => "m",
    reply: async () => {
      if (fail) throw new XError(403, "You are not allowed to create a Tweet with duplicate content.");
      return "r";
    },
  } as unknown as X;
  try {
    await assert.rejects(handleMention({ ...deps, x }, mention("300", "dave")), /X API 403/);
    assert.equal((await db`SELECT 1 FROM seen_tweets WHERE tweet_id = '300'`).length, 0);
    assert.equal((await db`SELECT status FROM passes WHERE handle = 'dave'`)[0]!.status, "rendered");
    fail = false;
    assert.equal(await handleMention({ ...deps, x }, mention("300", "dave")), "posted");
    assert.deepEqual(rendered, [21, 21]);
  } finally {
    await db.end();
    await rm(outDir, { recursive: true });
  }
});

for (const [why, failure] of [
  ["the connection dropped before X answered", new TypeError("fetch failed")],
  ["X answered 503, which it can do for a reply it created", new XError(503, "Service Unavailable")],
  ["X answered 408, which it can do for a reply it created", new XError(408, "Request Timeout")],
] as const) {
  test(`a reply that may have gone out is never posted again: ${why}`, { skip: !url }, async () => {
    const { db, outDir, deps } = await setup();
    let calls = 0;
    const x = {
      uploadImage: async () => "m",
      reply: async () => {
        calls += 1;
        throw failure;
      },
    } as unknown as X;
    try {
      await assert.rejects(handleMention({ ...deps, x }, mention("310", "nina")));
      assert.equal((await db`SELECT status FROM passes WHERE handle = 'nina'`)[0]!.status, "posting");
      assert.equal(await handleMention({ ...deps, x }, mention("310", "nina")), "post_uncertain");
      assert.equal(calls, 1);
      assert.equal((await db`SELECT 1 FROM seen_tweets WHERE tweet_id = '310'`).length, 1);
    } finally {
      await db.end();
      await rm(outDir, { recursive: true });
    }
  });
}

test("two bots handling the same comment at once post one reply between them", { skip: !url }, async () => {
  const { db, outDir, deps } = await setup();
  let replies = 0;
  const x = {
    uploadImage: async () => "m",
    reply: async () => {
      replies += 1;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return `r${replies}`;
    },
  } as unknown as X;
  try {
    const outcomes = await Promise.all([
      handleMention({ ...deps, x }, mention("330", "sam")),
      handleMention({ ...deps, x }, mention("330", "sam")),
    ]);
    assert.equal(replies, 1);
    assert.deepEqual(outcomes.sort(), ["post_uncertain", "posted"]);
    assert.equal((await db`SELECT status FROM passes WHERE handle = 'sam'`)[0]!.status, "posted");
  } finally {
    await db.end();
    await rm(outDir, { recursive: true });
  }
});

test("giving up on a mention never clears the guard against a second reply", { skip: !url }, async () => {
  const { db, outDir, deps } = await setup();
  try {
    await handleMention({ ...deps, x: undefined }, mention("320", "olive"));
    await handleMention({ ...deps, x: undefined }, mention("321", "paul"));
    await handleMention({ ...deps, x: undefined }, mention("322", "rita"));
    await db`UPDATE passes SET status = 'posting' WHERE handle = 'paul'`;
    await db`UPDATE passes SET status = 'posted' WHERE handle = 'rita'`;
    for (const who of ["uolive", "upaul", "urita"]) await giveUp(db, who);
    const rows = await db`SELECT handle, status FROM passes ORDER BY pass_no`;
    assert.deepEqual(rows.map((r) => [r.handle, r.status]), [["olive", "failed"], ["paul", "posting"], ["rita", "posted"]]);
  } finally {
    await db.end();
    await rm(outDir, { recursive: true });
  }
});

test("a dry run numbers and remembers apart from the live tables", { skip: !url }, async () => {
  const { db: live, outDir, rendered, deps } = await setup();
  await live`DROP SCHEMA IF EXISTS ${live(DRY_RUN_SCHEMA)} CASCADE`;
  const dry = createDb(url!, { schema: DRY_RUN_SCHEMA });
  try {
    await migrate(dry, DRY_RUN_SCHEMA);
    await migrate(dry, DRY_RUN_SCHEMA); // runs twice without error
    await handleMention({ ...deps, db: dry, x: undefined }, mention("600", "olga"));
    await handleMention({ ...deps, db: dry, x: undefined }, mention("601", "pete"));
    assert.deepEqual(rendered, [21, 22]);
    assert.equal((await live`SELECT count(*)::int AS n FROM passes`)[0]!.n, 0);
    assert.equal((await live`SELECT count(*)::int AS n FROM seen_tweets`)[0]!.n, 0);

    // Going live, numbering starts at 21 as if the dry run never happened.
    await handleMention({ ...deps, x: undefined }, mention("700", "quinn"));
    assert.deepEqual(rendered, [21, 22, 21]);
  } finally {
    await live`DROP SCHEMA IF EXISTS ${live(DRY_RUN_SCHEMA)} CASCADE`;
    await dry.end();
    await live.end();
    await rm(outDir, { recursive: true });
  }
});

test("only one bot holds the lock; the next waits until it is released", { skip: !url }, async () => {
  const a = createDb(url!);
  const b = createDb(url!);
  const stop = new AbortController();
  try {
    const lockA = await holdLock(a, "live", stop.signal, () => {});
    assert.equal(await lockA.held(), true);
    let waits = 0;
    let bHasIt = false;
    const gotB = holdLock(b, "live", stop.signal, () => (waits += 1)).then((lock) => ((bHasIt = true), lock));
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(bHasIt, false);
    await lockA.release();
    const lockB = await gotB;
    assert.equal(bHasIt, true);
    assert.equal(waits, 1, "the wait is reported once, not on every retry");
    await lockB.release();

    // A dry run and the live bot do not block each other.
    const live = await holdLock(a, "live", stop.signal, () => assert.fail("live waited"));
    const dry = await holdLock(b, DRY_RUN_SCHEMA, stop.signal, () => assert.fail("dry run waited"));
    await dry.release();

    // A stop while waiting ends the wait instead of hanging.
    const waiting = holdLock(b, "live", stop.signal, () => {});
    stop.abort();
    await assert.rejects(waiting, { name: "AbortError" });
    await live.release();
  } finally {
    await a.end();
    await b.end();
  }
});

test("a lock whose connection is gone is reported as no longer held", { skip: !url }, async () => {
  const db = createDb(url!);
  const other = createDb(url!);
  try {
    const lock = await holdLock(db, "live", new AbortController().signal, () => {});
    // Postgres ends the lock's session, as a dropped connection would.
    await other`
      SELECT pg_terminate_backend(pid) FROM pg_locks
      WHERE locktype = 'advisory' AND objid = (hashtext('staq-xbot:live')::bigint & 4294967295)::oid`;
    assert.equal(await lock.held(), false);
    await lock.release();
  } finally {
    await db.end();
    await other.end();
  }
});
