import { setTimeout as sleep } from "node:timers/promises";
import Anthropic from "@anthropic-ai/sdk";
import { describeConfig, loadConfig } from "./config.mts";
import { createDb, isSeen, markSeen, migrate, newestSeen, setStatus } from "./db.mts";
import { createRenderer } from "./card.mts";
import { createWriter, loadExamples, loadPrompt } from "./writer.mts";
import { createX, RateLimited } from "./x.mts";
import { handleMention } from "./handle.mts";
import { shouldAnswer } from "./filter.mts";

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
  const config = loadConfig();
  log({ event: "start", ...describeConfig(config) });
  if (!config.x) throw new Error("the bot reads mentions from X, so the four X credentials are needed even for a dry run; use `pnpm try` to test without them");

  const db = createDb(config.XBOT_DATABASE_URL);
  await migrate(db);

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
  const deps = { db, writer, renderer, x: config.XBOT_DRY_RUN ? undefined : x, outDir: config.XBOT_OUT_DIR, log, bot };
  const audience = { bot, home: config.XBOT_HOME_ACCOUNTS, skip: config.XBOT_SKIP_ACCOUNTS };

  let stopping = false;
  const stop = () => {
    stopping = true;
    log({ event: "stopping" });
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const attempts = new Map<string, number>();

  while (!stopping) {
    try {
      let since = await newestSeen(db);
      if (!since && !config.XBOT_BACKFILL) {
        // First start: begin after the newest mention instead of answering history.
        const waiting = await x.mentions(me, undefined, 1);
        const newest = waiting.at(-1);
        if (newest) {
          await markSeen(db, newest.id);
          log({ event: "cursor-set", after: newest.id, skipped: waiting.length });
        }
        since = newest?.id;
      }

      const mentions = since === undefined && !config.XBOT_BACKFILL ? [] : await x.mentions(me, since);
      for (const m of mentions) {
        if (stopping) break;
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
            await setStatus(db, m.author.id, "failed");
            await markSeen(db, m.id);
            attempts.delete(m.id);
            log({ event: "gave-up", tweet: m.id });
          }
          // Stop this batch: everything after it is retried next poll, in order.
          break;
        }
      }
    } catch (error) {
      if (error instanceof RateLimited) {
        const wait = Math.max(error.resetAt.getTime() - Date.now(), 0) + 5_000;
        log({ event: "rate-limited", resumeAt: error.resetAt.toISOString() });
        await sleep(wait).catch(() => {});
        continue;
      }
      log({ event: "poll-error", error: (error as Error).message });
    }
    if (!stopping) await sleep(config.XBOT_POLL_SECONDS * 1000);
  }

  await renderer.close();
  await db.end();
  log({ event: "stopped" });
}

main().catch((error) => {
  log({ event: "fatal", error: (error as Error).message });
  process.exit(1);
});
