# 0026. The caller's address comes from the one header the host sets

- **Status:** Accepted
- **Date:** 2026-12-23
- **Applies to:**
  - `apps/api/src/http/rateLimit.ts`, `apps/api/src/config.ts` (`CLIENT_IP_HEADER`), `apps/api/src/app.ts`
  - `apps/mcp/src/app.ts`, `apps/mcp/src/api.ts`, `apps/mcp/src/config.ts`, `apps/mcp/src/server.ts`
  - `infra/selfhost/docker-compose.yml`, `.env.example`

## Context

- Rate limits count requests by the caller's address. The code took it from
  `cf-connecting-ip`, then from `x-forwarded-for`. Behind Railway a caller can
  write `cf-connecting-ip`, so every request could get a new window.
- Railway's docs name `X-Real-IP` as the caller's address. Its staff say on their
  forum that the public edge replaces a copy the caller sends. The docs don't
  promise it.
- Behind a Cloudflare Tunnel, Cloudflare sets `cf-connecting-ip`.

## Decision

- **`CLIENT_IP_HEADER` names the one header that is trusted:** `x-real-ip` by
  default, for Railway, and `cf-connecting-ip` in `infra/selfhost`.
- **There is no fallback to another header.** Requests without it share one window.
- **The MCP passes its caller's address to the API in the same header.** It arrives
  only when the two talk directly. Through the API's public address the host
  replaces it, so all MCP users count as one caller there.

## Consequences

- Moving either service to another host means checking which header that host sets
  and whether it replaces a caller's copy. The launch guide has the check.
- Through the public address, MCP users share the API's 600 requests a minute. That
  suits a small pilot. After it, raise `RATE_LIMIT_PER_IP_PER_MINUTE` on the API or
  connect the two privately.
- `rateLimit.test.ts` and `app.test.ts` pin that forged headers open no new window.
