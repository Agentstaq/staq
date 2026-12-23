# 0017. The admin site reads the chain on the server and caches one snapshot

- **Status:** Accepted, partly superseded by [0021](0021-admin-ships-its-history-and-only-reads-new-blocks.md)
- **Date:** 2026-12-08
- **Supersedes:** the "chain data is read in the browser" decision in [0015](0015-admin-dashboard-locked-and-read-only.md). The rest of 0015 stands.
- **Applies to:** `apps/admin/lib/chain.js`, `apps/admin/lib/status.js`, `apps/admin/lib/snapshot.js`, `apps/admin/functions/api/snapshot.js`, `apps/admin/site/js/app.js`

## Context

Every admin's browser scanned StaqHub's history itself: about 275 `eth_getLogs`
calls of 50,000 blocks each, then the status checks, then the reserve reads, one
after another. A first visit took well over a minute, and every new browser or
cleared cache paid it again. 0015 kept the scan in the browser because one
subrequest per range would pass Cloudflare's per-request subrequest limit.

## Decision

- **The scan runs in a Pages Function, using JSON-RPC batches.** 40 block
  ranges go in one HTTP request, two requests at a time, so a scan from the
  hub's deploy block is about 7 subrequests. Block times, reserve balances
  and vault positions are batched the same way. A full build is about 20
  subrequests, under the free plan's 50.
- **One snapshot holds everything the page shows**: chain logs and their block
  times, reserves, the status checks and how long each step took.
  `GET /api/snapshot` returns it, behind the same sign-in as the rest of the site.
- **Stale while revalidate.** A snapshot under 60 s old is served as it is.
  An older one is served at once and rebuilt in `waitUntil`, so the next load
  has new data. Only a missing snapshot makes a request wait for a build.
  The Refresh button forces a rebuild unless the snapshot is under 10 s old,
  so repeated clicks can't hammer the RPC.
- **No request reads more than 4,000,000 blocks** (80 ranges, one round of
  two batches, a few seconds). A first build is saved in steps: each call
  saves how far it got and returns a snapshot marked `complete: false` with
  its `progress`, and the browser calls again until it is complete. The
  single 20 s request this replaced was cut off by Cloudflare in production
  with its own 502, before the function could answer.
- **If the server's RPC refuses, the browser reads the history once.**
  From Cloudflare's shared egress, publicnode answers 50,000-block log
  queries with "Too many requests. Get a personal token", while it serves
  the same queries to an admin's browser and serves small recent ranges to
  the server. So when a build step fails, the dashboard runs the same
  scanner (`site/js/chain.js`, shared by both) in the browser and posts the
  result to `POST /api/snapshot`. The server accepts it only from the same
  origin, only for the v2 hub, and only if every log is a well formed
  `Allocated` or `ReserveCreated` event below the stated block; then it
  reads the rest itself, adds reserves and status, and stores the snapshot
  for every admin. Admins are on the allowlist, so a submitted history is
  trusted as far as its shape; the backfill is logged with the admin's email.
  The CSP's `connect-src` allows publicnode again for this.
- **Only an explicit archive refusal is a gap.** Any other refusal fails the
  step loudly and keeps the history already read, so a rate limit can never
  show up as "no saves".
- **Gaps heal.** After a complete scan, the server retries the earliest
  gap, up to one step of blocks. A provider that serves old blocks (an
  archive RPC set as `BASE_RPC_URL`) fills it in on the next refresh. A
  provider that still refuses is asked again only every six hours, or at once
  when the RPC in use changes.
- **A rebuild reads only new blocks.** It starts from the last block it read,
  so history the RPC later prunes is kept.
- **Two stores.** The Cache API, per colo, holds the latest copy. If a KV
  namespace is bound as `ADMIN_STORE`, a durable copy is written there too,
  when saves change or every 10 minutes, so a cold colo or a deploy starts
  from history and not from scratch. KV is optional: without it, a cold colo
  rebuilds once.
- **The browser keeps the last snapshot in `localStorage`** and paints from it
  before the network answers, then swaps in the new one.

## Consequences

- The first build in a colo with nothing stored takes about five calls of
  3 to 8 s each, with a progress bar. Every load after it is a cache read
  (milliseconds), and a refresh with new blocks takes about 3 s.
- A build error is returned as a 503 with the reason, and a failing step
  keeps the progress already saved.
- Data shown can be up to about a minute old. The top bar says how old.
- The RPC still refuses blocks before about 1 Oct 2026 without a key, so that
  window stays a recorded gap, as in 0015.
