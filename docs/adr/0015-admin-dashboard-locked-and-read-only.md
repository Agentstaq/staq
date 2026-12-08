# 0015. The admin dashboard is its own locked, read-only site

- **Status:** Accepted; the password lock is superseded by [0016](0016-admin-signs-in-with-google-allowlist.md), and reading the chain in the browser by [0017](0017-admin-reads-the-chain-on-the-server-and-caches-it.md)
- **Date:** 2026-12-07
- **Applies to:** `apps/admin/lib/status.js`, `.github/workflows/deploy-admin.yml`

## Context

The team wants one page with savings activity, reserves, yield, system health
and Stocks Maxxing status, at `admin.agentstaq.xyz`, and a stranger who finds
it must only see a password page.

## Decision

- It is a separate Cloudflare Pages project, `staq-admin`, not a route on the
  public site, so the public site ships nothing admin-related.
- The lock runs server-side in a Pages Function middleware. Without a signed
  session cookie no page, script or data is served. A client-side password
  would ship the dashboard to anyone who views source.
- It is read-only. It holds no keys and calls no write endpoint.
- Chain data is read in the browser from the public Base RPC, 50,000 blocks per
  request, and cached in `localStorage`. A Pages Function cannot do the first
  scan itself: it would need hundreds of subrequests, above Cloudflare's
  per-request limit.
- Calls that need a secret or are blocked by the API's CORS list (API and
  Railway health, `/v1/stocks`, Morpho, GitHub Actions) go through
  `/api/status`, behind the same lock. The API's allowed origins are unchanged.
- Which backend is serving `api.agentstaq.xyz` is read from response headers:
  Railway adds `x-railway-request-id`.

## Consequences

- History before the RPC's oldest served block (about 1 Oct 2026) is missing,
  and the page states the gap rather than hiding it.
- Saves that skip `StaqHub.allocate` are not counted.
- Brute force is slowed (1.2 s per wrong try) but not rate-limited per IP; use a
  long password, or add a Cloudflare rate-limit rule on `/login`.
