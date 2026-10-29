import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, migrate } from "./db.mts";
import { handleMention } from "./handle.mts";
import type { Mention, X } from "./x.mts";
import type { ReplyInput } from "./writer.mts";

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
    assert.equal(await handleMention({ ...deps, x }, mention("201", "carol", "again!")), "already-has-pass");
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

test("a post that fails leaves the mention unseen, and the retry reuses the number", { skip: !url }, async () => {
  const { db, outDir, rendered, deps } = await setup();
  let fail = true;
  const x = {
    uploadImage: async () => "m",
    reply: async () => {
      if (fail) throw new Error("X is down");
      return "r";
    },
  } as unknown as X;
  try {
    await assert.rejects(handleMention({ ...deps, x }, mention("300", "dave")), /X is down/);
    assert.equal((await db`SELECT 1 FROM seen_tweets WHERE tweet_id = '300'`).length, 0);
    fail = false;
    assert.equal(await handleMention({ ...deps, x }, mention("300", "dave")), "posted");
    assert.deepEqual(rendered, [21, 21]);
  } finally {
    await db.end();
    await rm(outDir, { recursive: true });
  }
});
