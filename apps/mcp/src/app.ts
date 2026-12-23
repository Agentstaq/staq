import { createMcpHandler } from "@modelcontextprotocol/server";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { createStaqServer } from "./mcp.ts";
import type { Staq } from "./staq.ts";

export interface AppDeps {
  readonly staqFor: (callerIp: string | undefined) => Staq;
  readonly rateLimitPerIpPerMinute: number;
}

const MAX_BODY_BYTES = 64 * 1024;
const WINDOW_MS = 60_000;
const MAX_TRACKED_IPS = 10_000;

const callerIp = (c: Context): string | undefined =>
  c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim();

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const allow = perMinute(deps.rateLimitPerIpPerMinute);

  app.get("/", (c) => c.text("STAQ MCP server. Add this address with /mcp at the end to your AI agent as a custom connector. No login.\n"));
  app.get("/health", (c) => c.json({ ok: true }));

  app.use(
    "/mcp",
    cors({
      origin: "*",
      allowMethods: ["POST", "GET", "DELETE", "OPTIONS"],
      exposeHeaders: ["mcp-session-id", "mcp-protocol-version"],
    })
  );
  app.all("/mcp", async (c) => {
    const ip = callerIp(c);
    if (!allow(ip ?? "unknown")) return c.json({ error: "rate_limited" }, 429);
    const handler = createMcpHandler(() => createStaqServer(deps.staqFor(ip)), {
      maxRequestBodySize: MAX_BODY_BYTES,
      onerror: (error) => console.error(JSON.stringify({ event: "mcp_error", name: error.name })),
    });
    return handler.fetch(c.req.raw);
  });

  return app;
}

function perMinute(limit: number): (key: string) => boolean {
  const windows = new Map<string, { count: number; resetAt: number }>();
  return (key) => {
    const now = Date.now();
    const current = windows.get(key);
    if (current && now <= current.resetAt) {
      current.count += 1;
      return current.count <= limit;
    }
    if (windows.size >= MAX_TRACKED_IPS) {
      for (const [entry, value] of windows) if (now > value.resetAt) windows.delete(entry);
    }
    windows.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  };
}
