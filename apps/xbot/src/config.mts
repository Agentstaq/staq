import { z } from "zod";
import { handleList } from "./filter.mts";
import { X_API } from "./x.mts";

/**
 * Configuration.
 *
 * Every secret comes from the environment and is read once, here. None of them
 * is ever logged; `describeConfig()` is the only view of this that may be.
 */

/** An unset variable in a `.env` file arrives as `""`, not as absent. */
const optionalString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().min(1).optional()
);

const flag = (fallback: boolean) =>
  z.preprocess(
    (value) => (typeof value === "string" && value.trim() !== "" ? value.trim().toLowerCase() : undefined),
    z.enum(["true", "false"]).optional()
  ).transform((value) => (value === undefined ? fallback : value === "true"));

/** A comma-separated list of X handles; unset or blank gives the fallback. */
const handles = (fallback: string) =>
  z.preprocess((value) => (typeof value === "string" && value.trim() !== "" ? value : undefined), z.string().default(fallback)).transform(handleList);

const envSchema = z.object({
  XBOT_DATABASE_URL: z.string().min(1),

  /**
   * Posting is off unless this is exactly "false". A bot that replies in public
   * under the STAQ name should need someone to say so, not to forget to say
   * otherwise. In a dry run every card and reply is written to XBOT_OUT_DIR.
   */
  XBOT_DRY_RUN: flag(true),
  XBOT_OUT_DIR: z.string().min(1).default("out"),

  /**
   * Mentions are rate limited per 15 minutes; two minutes stays inside the
   * lowest paid tier with room for retries.
   */
  XBOT_POLL_SECONDS: z.coerce.number().int().min(15).default(120),

  /**
   * On a first start with no history, answer mentions already waiting rather
   * than starting from the newest one. Off by default so turning the bot on
   * never floods replies onto old comments.
   */
  XBOT_BACKFILL: flag(false),

  /** The APY the reply writer may quote, e.g. "4.1%". Variable; update it. */
  XBOT_MORPHO_APY: z.string().min(1),

  /**
   * Handles whose threads are STAQ's own, besides the bot's: a reply under
   * their posts is answered even when STAQ is only tagged. Comma separated.
   */
  XBOT_HOME_ACCOUNTS: handles("basedkabeer"),
  /** Handles never answered, such as other bots. Comma separated. */
  XBOT_SKIP_ACCOUNTS: handles("bankrbot,aero_agent"),

  XBOT_MODEL: z.string().min(1).default("claude-sonnet-5-5"),
  /** Read by the Anthropic SDK itself. Without it every reply comes from the vetted examples. */
  ANTHROPIC_API_KEY: optionalString,

  /** OAuth 1.0a user context for the bot's own X account. All four or none. */
  X_API_KEY: optionalString,
  X_API_SECRET: optionalString,
  X_ACCESS_TOKEN: optionalString,
  X_ACCESS_SECRET: optionalString,
  /** Only for the rehearsal, which points the bot at a local stand-in for X. */
  XBOT_X_API_BASE: z.string().url().default(X_API),
});

export type Config = z.infer<typeof envSchema> & { x: XCredentials | undefined };

export interface XCredentials {
  consumerKey: string;
  consumerSecret: string;
  token: string;
  tokenSecret: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    // Name the variables, never their values.
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    throw new Error(`invalid configuration:\n  ${problems.join("\n  ")}`);
  }
  const c = parsed.data;

  const parts = [c.X_API_KEY, c.X_API_SECRET, c.X_ACCESS_TOKEN, c.X_ACCESS_SECRET];
  const present = parts.filter((part) => part !== undefined).length;
  if (present !== 0 && present !== 4) {
    throw new Error("X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN and X_ACCESS_SECRET must be set together");
  }
  const x =
    present === 4
      ? { consumerKey: c.X_API_KEY!, consumerSecret: c.X_API_SECRET!, token: c.X_ACCESS_TOKEN!, tokenSecret: c.X_ACCESS_SECRET! }
      : undefined;

  if (!c.XBOT_DRY_RUN && !x) {
    throw new Error("XBOT_DRY_RUN=false needs the four X credentials");
  }
  return { ...c, x };
}

/** Safe to log. */
export function describeConfig(c: Config) {
  return {
    dryRun: c.XBOT_DRY_RUN,
    pollSeconds: c.XBOT_POLL_SECONDS,
    backfill: c.XBOT_BACKFILL,
    model: c.XBOT_MODEL,
    home: [...c.XBOT_HOME_ACCOUNTS],
    skip: [...c.XBOT_SKIP_ACCOUNTS],
    writer: c.ANTHROPIC_API_KEY ? "claude" : "examples-only",
    x: c.x ? "configured" : "absent",
  };
}
