import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import postgres from "postgres";

/**
 * The bot's own database: the `passes` and `seen_tweets` tables from the
 * handoff's schema.sql, used as delivered.
 *
 * It is a separate database from the API's, so the bot never reads or writes
 * anything the API owns.
 */
export type Db = ReturnType<typeof createDb>;

/**
 * Where a dry run keeps its passes and seen tweets: the same database, apart
 * from the live tables. A dry run that wrote to the live tables would use up
 * real pass numbers on cards nobody saw, and mark its comments seen, so going
 * live would never answer them and would start numbering after them.
 */
export const DRY_RUN_SCHEMA = "xbot_dry_run";

export function createDb(connectionString: string, options: { schema?: string } = {}) {
  return postgres(connectionString, {
    max: 4,
    idle_timeout: 30,
    // Never let a connection error print the URL, which carries the password.
    onnotice: () => {},
    ...(options.schema ? { connection: { search_path: options.schema } } : {}),
  });
}

/**
 * schema.sql is not idempotent (its CREATE SEQUENCE has no IF NOT EXISTS), so
 * it runs only when the passes table is missing, in one transaction. With a
 * `schema` (the one `createDb` was given), that schema is created first and
 * the tables go into it.
 */
export async function migrate(db: Db, schema?: string): Promise<void> {
  if (schema) await db`CREATE SCHEMA IF NOT EXISTS ${db(schema)}`;
  const [row] = await db`SELECT to_regclass('passes') IS NOT NULL AS ready`;
  if (!row?.ready) {
    const here = dirname(fileURLToPath(import.meta.url));
    const sql = await readFile(join(here, "..", "schema.sql"), "utf8");
    await db.begin((tx) => tx.unsafe(sql));
  }
  await db`ALTER TABLE passes
    ADD COLUMN IF NOT EXISTS bankr_username TEXT,
    ADD COLUMN IF NOT EXISTS bankr_wallet_address TEXT,
    ADD COLUMN IF NOT EXISTS bankr_wallet_status TEXT NOT NULL DEFAULT 'unchecked',
    ADD COLUMN IF NOT EXISTS bankr_wallet_checked_at TIMESTAMPTZ`;
}

export interface Lock {
  /**
   * False once the lock is gone, for example because its connection dropped.
   * Throws when it cannot tell, such as during a database outage, which is
   * not the same thing.
   */
  held(): Promise<boolean>;
  release(): Promise<void>;
}

/**
 * Wait until this is the only bot running with these tables, then hold that
 * for as long as the process lives.
 *
 * Railway starts a new deployment before it stops the old one, and two bots
 * polling the same mentions would both answer each comment. The lock is a
 * Postgres session lock on a connection set aside for it, so it goes away by
 * itself if the process dies. `name` keeps the live bot and a dry run apart:
 * advisory locks cover the whole database, not one schema.
 */
export async function holdLock(db: Db, name: string, signal: AbortSignal, onWait: () => void): Promise<Lock> {
  const key = `staq-xbot:${name}`;
  const conn = await db.reserve();
  let pid: number;
  try {
    for (let waited = false; ; waited = true) {
      const [row] = await conn`SELECT pg_try_advisory_lock(hashtext(${key})) AS ok, pg_backend_pid() AS pid`;
      if (row?.ok) {
        pid = row.pid;
        break;
      }
      if (!waited) onWait();
      await sleep(5_000, undefined, { signal });
    }
  } catch (error) {
    conn.release();
    throw error;
  }
  // Asked through the pool, about the lock's session, rather than on the lock's
  // own connection: once that connection has dropped, the driver cannot be
  // relied on to answer a query on it. A one-number advisory lock is listed
  // with the number's high half as classid and its low half as objid.
  const held = async () => {
    const [row] = await db`
      SELECT EXISTS (
        SELECT 1 FROM pg_locks
        WHERE locktype = 'advisory' AND granted AND pid = ${pid} AND objsubid = 1
          AND classid = ((hashtext(${key})::bigint >> 32) & 4294967295)::oid
          AND objid = (hashtext(${key})::bigint & 4294967295)::oid
      ) AS held`;
    return row?.held === true;
  };
  return {
    held,
    release: async () => {
      if (await held().catch(() => false)) await conn`SELECT pg_advisory_unlock(hashtext(${key}))`.catch(() => {});
      conn.release();
    },
  };
}

/**
 * `posting` is set just before a reply is sent and cleared once X's answer is
 * recorded. A pass left in `posting` means a reply may be live with no record
 * of it, so it is never posted again.
 */
export type PassStatus = "issued" | "rendered" | "posting" | "posted" | "failed";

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

/** The card is drawn. Never moves a pass back from `posting` or `posted`. */
export async function markRendered(db: Db, xUserId: string): Promise<void> {
  await db`
    UPDATE passes SET status = 'rendered'
    WHERE x_user_id = ${xUserId} AND status NOT IN ('posting', 'posted')`;
}

/**
 * Claim the right to post this pass's reply: `rendered` to `posting`, in one
 * statement, so of two bots about to post the same reply (a redeploy overlap
 * after a lost lock) only one gets true.
 */
export async function claimPost(db: Db, xUserId: string): Promise<boolean> {
  const rows = await db`
    UPDATE passes SET status = 'posting'
    WHERE x_user_id = ${xUserId} AND status = 'rendered'
    RETURNING 1`;
  return rows.length === 1;
}

/** X refused the reply, so nothing was posted: let it be claimed again. */
export async function unclaimPost(db: Db, xUserId: string): Promise<void> {
  await db`UPDATE passes SET status = 'rendered' WHERE x_user_id = ${xUserId} AND status = 'posting'`;
}

/**
 * Mark a pass `failed` after its mention was given up on, unless its reply
 * may be live (`posting`) or is (`posted`): those must keep the status that
 * stops a second reply.
 */
export async function giveUp(db: Db, xUserId: string): Promise<void> {
  await db`
    UPDATE passes SET status = 'failed'
    WHERE x_user_id = ${xUserId} AND status NOT IN ('posting', 'posted')`;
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

export async function cacheBankrWallet(
  db: Db,
  xUserId: string,
  username: string,
  result: { status: "found"; address: string } | { status: "not_found" | "error" }
): Promise<void> {
  await db`
    UPDATE passes
    SET bankr_username = ${username},
        bankr_wallet_address = ${result.status === "found" ? result.address : null},
        bankr_wallet_status = ${result.status},
        bankr_wallet_checked_at = now()
    WHERE x_user_id = ${xUserId}
      AND bankr_wallet_address IS NULL`;
}

export async function hasBankrWallet(db: Db, xUserId: string): Promise<boolean> {
  const [row] = await db`SELECT bankr_wallet_address FROM passes WHERE x_user_id = ${xUserId}`;
  return typeof row?.bankr_wallet_address === "string";
}
