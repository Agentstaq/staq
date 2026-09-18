import type { MiddlewareHandler } from "hono";

/**
 * A small fixed-window rate limiter for the unauthenticated routes.
 *
 * In-process on purpose: it is a guard against an agent in a retry loop and
 * casual abuse, not against a distributed attacker. Behind more than one
 * instance this needs to move to Redis, and the comment should move with it.
 */
export function rateLimit(perMinute: number): MiddlewareHandler {
  const windows = new Map<string, { count: number; resetAt: number }>();

  return async (c, next) => {
    const key =
      c.req.header("cf-connecting-ip") ??
      c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
      "unknown";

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

    // Keep the map from growing without bound under many distinct callers.
    if (windows.size > 10_000) {
      for (const [entry, value] of windows) {
        if (now > value.resetAt) windows.delete(entry);
      }
    }

    await next();
  };
}
