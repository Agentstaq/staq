import { setTimeout as sleep } from "node:timers/promises";
import Anthropic from "@anthropic-ai/sdk";
import { describeConfig, loadConfig } from "./config.ts";
import { createDb, DRY_RUN_SCHEMA, giveUp, holdLock, isSeen, markSeen, migrate, newestSeen, type Lock } from "./db.ts";
import { createRenderer } from "./card.ts";
import { createWriter, loadExamples, loadPrompt } from "./writer.ts";
import { createX, RateLimited } from "./x.ts";
import { handleMention } from "./handle.ts";
import { shouldAnswer } from "./filter.ts";
import { lookupBankrWallet } from "./bankr.ts";

/**
 * The reply-card bot: poll the account's mentions, and answer each new
 * commenter once with their numbered Reserve Pass.
 *
 * Mentions are read even in a dry run (that needs the X credentials); only
 * uploading and posting are skipped.
 */

const log = (event: Record<string, unknown>) => console.log(JSON.stringify({ at: new Date().toISOString(), ...event }));

/** A mention that fails this many times is given up on, so one bad tweet never blocks the queue. */
const MAX_ATTEMPTS = 3;

async function main() {
  if (process.env.XBOT_ENABLED === "false") {
    log({ event: "disabled" });
    return;
  }

  const config = loadConfig();
  log({ event: "start", ...describeConfig(config) });
  if (!config.x) throw new Error("the bot reads mentions from X, so the four X credentials are needed even for a dry run; use `pnpm try` to test without them");

  const stopped = new AbortController();
  const stopping = () => stopped.signal.aborted;
  const stop = () => {
    if (stopping()) return;
    stopped.abort();
    log({ event: "stopping" });
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  // A dry run keeps its own passes and seen tweets, apart from the live ones.
  const schema = config.XBOT_DRY_RUN ? DRY_RUN_SCHEMA : undefined;
  const db = createDb(config.XBOT_DATABASE_URL, schema ? { schema } : {});

  // The lock comes before the tables, so two bots starting together never
  // both try to create them.
  let lock: Lock;
  try {
    lock = await holdLock(db, schema ?? "live", stopped.signal, () =>
      log({ event: "waiting_for_lock", detail: "another bot is running with these tables" })
    );
  } catch (error) {
    await db.end();
    if (stopping()) return log({ event: "stopped" });
    throw error;
  }
  await migrate(db, schema);
  log({ event: "database", tables: schema ?? "live" });

  const x = createX(config.x, config.XBOT_X_API_BASE);
  const bot = await x.me();
  const me = bot.id;
  const writer = createWriter({
    system: await loadPrompt(config.XBOT_MORPHO_APY),
    examples: await loadExamples(config.XBOT_MORPHO_APY),
    model: config.XBOT_MODEL,
    apy: config.XBOT_MORPHO_APY,
    client: config.ANTHROPIC_API_KEY ? new Anthropic() : undefined,
  });
  const renderer = createRenderer();
  const deps = { db, writer, renderer, x: config.XBOT_DRY_RUN ? undefined : x, ...(config.XBOT_DRY_RUN ? {} : { bankrLookup: lookupBankrWallet }), outDir: config.XBOT_OUT_DIR, log, bot };
  const audience = { bot, home: config.XBOT_HOME_ACCOUNTS, skip: config.XBOT_SKIP_ACCOUNTS };
  // Sleeps end early on SIGTERM, so a redeploy is not held up by a poll interval.
  const pause = (ms: number) => sleep(ms, undefined, { signal: stopped.signal }).catch(() => {});

  const attempts = new Map<string, number>();
  let exitCode = 0;

  while (!stopping()) {
    try {
      // A check that cannot run (the database is down) throws, and is retried
      // next poll like any other poll error. Only a lock known to be gone ends
      // the bot: another may be answering by now, so the restart waits its turn.
      if (!(await lock.held())) {
        log({ event: "lock_lost" });
        exitCode = 1;
        break;
      }
      let since = await newestSeen(db);
      if (!since && !config.XBOT_BACKFILL) {
        // First start: begin after the newest mention instead of answering history.
        const waiting = await x.recentMentions(me);
        const newest = waiting.at(-1);
        if (newest) {
          await markSeen(db, newest.id);
          log({ event: "cursor_set", after: newest.id, skipped: waiting.length });
        }
        since = newest?.id;
      }

      const mentions = since === undefined && !config.XBOT_BACKFILL ? [] : await x.mentions(me, since);
      for (const m of mentions) {
        if (stopping()) break;
        if (m.author.id === me || (await isSeen(db, m.id))) continue;
        const verdict = shouldAnswer(m, audience);
        if (!verdict.answer) {
          // Before a pass is issued, so skipped mentions never use up a number.
          await markSeen(db, m.id);
          log({ event: "skip", reason: verdict.reason, tweet: m.id, handle: m.author.username });
          continue;
        }
        try {
          await handleMention(deps, m);
          attempts.delete(m.id);
        } catch (error) {
          if (error instanceof RateLimited) throw error;
          const n = (attempts.get(m.id) ?? 0) + 1;
          attempts.set(m.id, n);
          log({ event: "failed", tweet: m.id, attempt: n, error: (error as Error).message });
          if (n >= MAX_ATTEMPTS) {
            await giveUp(db, m.author.id);
            await markSeen(db, m.id);
            attempts.delete(m.id);
            log({ event: "gave_up", tweet: m.id });
          }
          // Stop this batch: everything after it is retried next poll, in order.
          break;
        }
      }
    } catch (error) {
      if (error instanceof RateLimited) {
        const wait = Math.max(error.resetAt.getTime() - Date.now(), 0) + 5_000;
        log({ event: "rate_limited", resumeAt: error.resetAt.toISOString() });
        await pause(wait);
        continue;
      }
      log({ event: "poll_error", error: (error as Error).message });
    }
    if (!stopping()) await pause(config.XBOT_POLL_SECONDS * 1000);
  }

  await renderer.close();
  await lock.release();
  await db.end();
  log({ event: "stopped" });
  process.exitCode = exitCode;
}

main().catch((error) => {
  log({ event: "fatal", error: (error as Error).message });
  process.exit(1);
});
