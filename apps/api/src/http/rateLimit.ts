import type { Context, MiddlewareHandler } from "hono";

export type RateLimitKey = (c: Context) => string | Promise<string>;

export const callerIp = (c: Context): string =>
  c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";

const WALLET_IN_PATH = /^\/v1\/wallets\/(0x[a-fA-F0-9]{40})(?:\/|$)/;
const PATHS_NAMING_THE_WALLET_IN_THE_BODY = new Set(["/v1/quotes", "/v1/auth/nonce"]);

async function requestedWallet(c: Context): Promise<string> {
  const inPath = WALLET_IN_PATH.exec(c.req.path)?.[1];
  if (inPath !== undefined) return inPath.toLowerCase();
  if (c.req.method !== "POST" || !PATHS_NAMING_THE_WALLET_IN_THE_BODY.has(c.req.path)) return "";
  const body: unknown = await c.req.json().catch(() => undefined);
  const wallet = (body as { wallet?: unknown } | null | undefined)?.wallet;
  return typeof wallet === "string" && /^0x[a-fA-F0-9]{40}$/.test(wallet) ? wallet.toLowerCase() : "";
}

export const callerIpAndWallet: RateLimitKey = async (c) => `${callerIp(c)}|${await requestedWallet(c)}`;

export function rateLimit(perMinute: number, keyOf: RateLimitKey = callerIp): MiddlewareHandler {
  const windows = new Map<string, { count: number; resetAt: number }>();

  return async (c, next) => {
    const key = await keyOf(c);

    const now = Date.now();
    const window = windows.get(key);

    if (!window || now > window.resetAt) {
      windows.set(key, { count: 1, resetAt: now + 60_000 });
    } else {
      window.count += 1;
      if (window.count > perMinute) {
        return c.json({ error: "rate_limited" }, 429);
      }
    }

    if (windows.size > 10_000) {
      for (const [entry, value] of windows) {
        if (now > value.resetAt) windows.delete(entry);
      }
    }

    await next();
  };
}
