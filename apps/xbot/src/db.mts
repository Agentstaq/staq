import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import postgres from "postgres";

/**
 * The bot's own database: the `passes` and `seen_tweets` tables from the
 * handoff's schema.sql, used as delivered.
 *
 * It is a separate database from the API's, so the bot never reads or writes
 * anything the API owns.
 */
export type Db = ReturnType<typeof createDb>;

export function createDb(connectionString: string) {
  return postgres(connectionString, {
    max: 4,
    idle_timeout: 30,
    // Never let a connection error print the URL, which carries the password.
    onnotice: () => {},
  });
}

/**
 * schema.sql is not idempotent (its CREATE SEQUENCE has no IF NOT EXISTS), so
 * it runs only when the passes table is missing, in one transaction.
 */
export async function migrate(db: Db): Promise<void> {
  const [row] = await db`SELECT to_regclass('passes') IS NOT NULL AS ready`;
  if (row?.ready) return;
  const here = dirname(fileURLToPath(import.meta.url));
  const schema = await readFile(join(here, "..", "schema.sql"), "utf8");
  await db.begin((tx) => tx.unsafe(schema));
}

export type PassStatus = "issued" | "rendered" | "posted" | "failed";

export interface Pass {
  passNo: number;
  status: PassStatus;
  saveRule: number;
  issuedAt: Date;
  isNew: boolean;
}

/**
 * Issue-or-fetch, so two comments from one account never get two numbers. A
 * returning account keeps its first number and save rule.
 *
 * The existing pass is looked up first because Postgres draws the sequence
 * value before it checks the conflict: an INSERT that ends in DO NOTHING still
 * burns a number, so every repeat comment and every retry would leave a gap.
 * The insert keeps its ON CONFLICT for the rare race between the two.
 */
export async function issuePass(
  db: Db,
  p: { xUserId: string; handle: string; displayName: string; saveRule: number; sourceTweet: string }
): Promise<Pass> {
  const existing = () => db`SELECT pass_no, status, save_rule, issued_at FROM passes WHERE x_user_id = ${p.xUserId}`;
  let [row] = await existing();
  const isNew = !row;
  if (!row) {
    [row] = await db`
      INSERT INTO passes (x_user_id, handle, display_name, save_rule, source_tweet)
      VALUES (${p.xUserId}, ${p.handle}, ${p.displayName}, ${p.saveRule}, ${p.sourceTweet})
      ON CONFLICT (x_user_id) DO NOTHING
      RETURNING pass_no, status, save_rule, issued_at`;
    row ??= (await existing())[0];
  }
  if (!row) throw new Error("pass vanished between insert and select");
  return {
    passNo: Number(row.pass_no),
    status: row.status as PassStatus,
    saveRule: Number(row.save_rule),
    issuedAt: new Date(row.issued_at),
    isNew,
  };
}

export async function setStatus(db: Db, xUserId: string, status: PassStatus, replyTweet?: string): Promise<void> {
  await db`
    UPDATE passes SET status = ${status}, reply_tweet = COALESCE(${replyTweet ?? null}, reply_tweet)
    WHERE x_user_id = ${xUserId}`;
}

export async function markSeen(db: Db, tweetId: string): Promise<void> {
  await db`INSERT INTO seen_tweets (tweet_id) VALUES (${tweetId}) ON CONFLICT DO NOTHING`;
}

export async function isSeen(db: Db, tweetId: string): Promise<boolean> {
  const rows = await db`SELECT 1 FROM seen_tweets WHERE tweet_id = ${tweetId}`;
  return rows.length > 0;
}

/**
 * The newest tweet handled, as the `since_id` for the next poll. Tweet IDs are
 * decimal strings that grow over time, so longer is newer, then lexical order.
 */
export async function newestSeen(db: Db): Promise<string | undefined> {
  const [row] = await db`
    SELECT tweet_id FROM seen_tweets ORDER BY length(tweet_id) DESC, tweet_id DESC LIMIT 1`;
  return row?.tweet_id;
}
