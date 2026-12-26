# 0027. The admin site ships its history and only reads new blocks

- **Status:** Accepted
- **Date:** 2026-12-22
- **Supersedes:** the first-build scan and the browser backfill in [0017](0017-admin-reads-the-chain-on-the-server-and-caches-it.md). Its single snapshot and stale-while-revalidate cache stand.
- **Applies to:** `apps/admin/lib/chain.js`, `apps/admin/lib/history.js`, `apps/admin/lib/snapshot.js`, `apps/admin/lib/products.js`, `apps/admin/functions/api/snapshot.js`, `apps/admin/scripts/history.mjs`

## Context

Every new region, deploy or lost cache made the dashboard read StaqHub from its
first block again. That is over 22 million blocks for a few dozen events, and
it stopped working:

- publicnode answers old ranges with "Archive requests require a personal
  token". The block where that starts keeps moving forward, so saves dropped
  out of the totals.
- Base now makes a block about every 0.2 s, roughly 432,000 a day.
- The browser that took over when the server was refused hit the same limits,
  behind a progress screen that ran for over a minute.

## Decision

- **History is a file.** `lib/history.js` holds every event from launch, read
  once from an archive RPC and checked against its receipt. It is public chain
  data and cannot change.
- **The server reads only blocks after it**, in order. A refused range is asked
  again, then asked of the next RPC, and is never skipped. Progress is exactly
  "every block up to N", so there are no gaps to track or heal.
- **A page never waits.** With no snapshot, the shipped history is served at
  once and the first refresh runs behind it.
- **A snapshot is `complete` only when** it has reached the settled head and
  every event has its time and calldata. Otherwise the page says up to when
  saves are counted. A balance nobody answers is an error, never zero.
- **Events are read 300 blocks behind the head**, because an RPC node that lags
  answers a too-new range with an empty list and no error.
- **Prices and index facts are fetched on the server**, one source at a time,
  so one failing marks only its own card.

Not chosen: an indexer or a hosted database, which is a service to run for a
few dozen rows; a daily job that refreshes the file
and redeploys, because the live site should only change when someone merges;
and Blockscout, which sits behind a bot check.

## Consequences

- The browser scan, its `POST` endpoint and its CSP entry are gone.
  `connect-src` is `'self'`.
- After a long quiet spell the page catches up over several refreshes and says
  up to when saves are counted. A provider in `BASE_RPC_URL` makes that much faster.
- If every RPC refuses for days, totals are late but labelled, never wrong.
- `lib/snapshot.test.js` pins that ranges are never skipped, that a slow
  refresh cannot undo a faster one, and that the shipped file is finished.
  `site/js/metrics.test.js` pins what counts as a save and the team split.
