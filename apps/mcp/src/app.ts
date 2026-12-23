import { createMcpHandler } from "@modelcontextprotocol/server";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import { createStaqServer } from "./mcp.ts";
import { PROFILE_NAMES, VIEW_ONLY_SESSION, profileFor, type ProfileName } from "./profiles.ts";
import type { Staq } from "./staq.ts";

export interface AppDeps {
  readonly staqFor: (callerIp: string | undefined) => Staq;
  readonly rateLimitPerIpPerMinute: number;
  readonly swaps: boolean;
}

const MAX_BODY_BYTES = 64 * 1024;
const WINDOW_MS = 60_000;
const MAX_TRACKED_IPS = 10_000;

const callerIp = (c: Context): string | undefined =>
  c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim();

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const allow = perMinute(deps.rateLimitPerIpPerMinute);

  app.get("/", (c) =>
    c.text("STAQ MCP server. Add this address with /mcp at the end to your AI as a custom connector. No login. ChatGPT is view only.\n")
  );
  app.get("/health", (c) => c.json({ ok: true }));

  const serve = async (c: Context, asked: ProfileName | undefined) => {
    const ip = callerIp(c);
    if (!allow(ip ?? "unknown")) return c.json({ error: "rate_limited" }, 429);
    const body: unknown = c.req.method === "POST" ? await c.req.raw.clone().json().catch(() => undefined) : undefined;
    const profile = profileFor(asked, {
      userAgent: c.req.header("user-agent"),
      sessionId: c.req.header("mcp-session-id"),
      body,
    });
    const handler = createMcpHandler(() => createStaqServer(deps.staqFor(ip), { profile, swaps: deps.swaps }), {
      maxRequestBodySize: MAX_BODY_BYTES,
      onerror: (error) => console.error(JSON.stringify({ event: "mcp_error", name: error.name })),
    });
    const response = await handler.fetch(c.req.raw);
    if (!profile.viewOnly) return response;
    const headers = new Headers(response.headers);
    headers.set("mcp-session-id", VIEW_ONLY_SESSION);
    return new Response(response.body, { status: response.status, headers });
  };

  for (const [path, asked] of [["/mcp", undefined], ...PROFILE_NAMES.map((name) => [`/${name}/mcp`, name])] as const) {
    app.use(
      path as string,
      cors({
        origin: "*",
        allowMethods: ["POST", "GET", "DELETE", "OPTIONS"],
        exposeHeaders: ["mcp-session-id", "mcp-protocol-version"],
      }),
      bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: "too_large" }, 413) })
    );
    app.all(path as string, (c) => serve(c, asked as ProfileName | undefined));
  }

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
