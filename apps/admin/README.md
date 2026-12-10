# STAQ admin

Read-only dashboard for the team at **admin.agentstaq.xyz**. Admins sign in
with Google, and only emails on the admin list get in. Nothing on it can move
funds or change settings.

## Sections

| Key | Section | What it shows |
|---|---|---|
| 1 | Overview | Money held for savers and where it sits (Morpho or idle); saved, saves, active and new savers against the previous period; total saved over time; saved per day; new versus returning savers; latest saves; a health summary |
| 2 | Savings | Every save with search and paging, save sizes, a weekday-by-hour heatmap, top savers |
| 3 | Reserves | Every reserve, sortable, with its idle and Morpho split, earned yield and totals; the STAQ fee and vault allowlist |
| 4 | Yield | Net APY now and over time, vault size, what reserves earn per year at today's rate and STAQ's share |
| 5 | System | API health and response time, which backend serves the API, Railway, StaqHub, Morpho, CI, operator gas, RPC lag, save history coverage, your session |
| 6 | Stocks | The STAQ index from `GET /v1/stocks`: weights against targets, once it is live |

The date range (7, 30, 90 days, all time) applies to every chart and figure
in the section. Every chart has a table view, keyboard focus and a hover
readout. The page follows the system's light or dark theme, which can be
overridden from the top bar, and it respects reduced motion. `R` refreshes.
The page also refreshes itself every two minutes.

## How sign-in works

`functions/_middleware.js` runs on Cloudflare before anything is served.
Without a valid session, every path returns the sign-in page with status 401
(JSON on `/api/*`), so no dashboard code or data reaches a stranger. A 401 from
`curl` is the site working, not a fault.

1. `/auth/google` sends the browser to Google with PKCE, a `state` and a
   `nonce`, sealed in a ten-minute cookie.
2. `/auth/callback` checks the `state`, exchanges the code, and verifies the ID
   token's signature against Google's keys, plus its issuer, audience, expiry,
   nonce and `email_verified`.
3. If the email is on `ADMIN_EMAILS`, a signed 12-hour session cookie is set.
   The list is checked again on **every** request, so removing an email locks
   that person out immediately.

There is no password, so there is nothing to brute force. The reasons for each
choice are in [ADR 0016](../../docs/adr/0016-admin-signs-in-with-google-allowlist.md).

## Setup (once)

1. **Google Cloud console**, APIs and Services, Credentials: create an OAuth
   client ID of type *Web application*.
   - Authorized redirect URI: `https://admin.agentstaq.xyz/auth/callback`
   - On the OAuth consent screen, only the `openid` and `email` scopes are
     needed.
2. **Cloudflare**, Pages project `staq-admin`, Settings, Variables and secrets
   (Production). Add these as **secrets**:

   | Name | Required | Value | Without it |
   |---|---|---|---|
   | `GOOGLE_CLIENT_ID` | yes | from step 1 | the site serves a 503 |
   | `GOOGLE_CLIENT_SECRET` | yes | from step 1 | the site serves a 503 |
   | `ADMIN_EMAILS` | yes | comma-separated Google emails, e.g. `a@gmail.com, b@gmail.com` | the site serves a 503 |
   | `SESSION_SECRET` | yes | 32+ random characters (`openssl rand -base64 48`) | the site serves a 503 |
   | `RAILWAY_HEALTH_URL` | no | Railway's `/v1/health` URL, to check Railway directly | the Railway card says "Not set" |
   | `GITHUB_TOKEN` | no | fine-grained, repo `Agentstaq/staq`, Actions: read only | the CI card says "Not set" and the CI list is empty |
   | `BASE_RPC_URL` | no | your own Base RPC, see "How data loads" | publicnode alone, so older history stays missing |

   Remove the old `ADMIN_PASSWORD`; nothing reads it now.
3. Merge to master. `.github/workflows/deploy-admin.yml` deploys it.

Until all four required values are set, the site serves a 503 and nothing else.

Adding or removing an admin is an edit to `ADMIN_EMAILS`, with no deploy
needed. Changing `SESSION_SECRET` signs everyone out.

## Running it locally

```sh
cd apps/admin
cp .dev.vars.example .dev.vars
npx wrangler@4 pages dev site --port 8799
```

Fill in `.dev.vars` first. It is gitignored, and Wrangler reads it on its own.

Add `http://localhost:8799/auth/callback` as a second redirect URI on the
Google client to sign in locally.

## Tests

`pnpm --filter staq-admin test` runs the sign-in tests (`lib/auth.test.js`),
the chain scan and cache tests (`lib/snapshot.test.js`) and the dashboard's
number tests (`site/js/metrics.test.js`).

## How data loads

`/api/snapshot` reads the chain, reserves and status checks on the server, in
batched RPC calls, and caches the result at the edge. A copy under a minute old
is served as it is; an older one is served at once and rebuilt in the
background. The browser also keeps the last copy, so the page paints before the
network answers. Only the very first load in a region waits for a build: it
runs in steps of a few seconds each, with a progress bar, until history is read.
If the server's RPC refuses (publicnode rate limits Cloudflare's servers), the
browser reads the history once instead and hands it to the server, which
checks its shape and keeps it for every admin. See [ADR 0017](../../docs/adr/0017-admin-reads-the-chain-on-the-server-and-caches-it.md).

To keep history across deploys and regions, bind a KV namespace as
`ADMIN_STORE` on the `staq-admin` Pages project (Settings, Bindings). It's
optional.

The chain is read from `base-rpc.publicnode.com`. To use your own provider
first, set `BASE_RPC_URL` (one URL, or several separated by commas) as a
Pages secret; publicnode stays as the fallback. The provider must accept
JSON-RPC batches and `eth_getLogs` over 50,000 blocks (Alchemy's paid plans do;
free tiers of Alchemy and QuickNode allow only 10 and 5 blocks). If it also
serves old blocks, the history publicnode skipped is filled in on the next
refresh after a deploy.

To see what the deployment is set to, open the project in Cloudflare
(Settings, Variables and secrets); the names are listed there even though the
values are hidden.

## Limits

- **Old history needs an archive RPC.** publicnode only serves logs from block
  55,000,000 (9 Nov 2026) onwards, and answers older ranges with "Archive
  requests require a personal token". StaqHub went live on 19 Sep 2026 at
  block 51,522,161, so without an archive provider in `BASE_RPC_URL` the saves
  between those two blocks are not counted. The Overview says which dates are
  missing and the RPC's last refusal. The oldest block publicnode serves has
  moved forward before, and history already read is kept only while a stored
  snapshot survives, so binding `ADMIN_STORE` keeps the gap from growing.
- **Only `allocate` counts as a save, and that is every save.** The skill makes
  each save one `StaqHub.allocate` call and never a plain transfer (see
  `skill/staq/SKILL.md`), and `allocate` emits `Allocated`, which is what the
  dashboard reads. USDC sent straight to a reserve is not a save and is not
  counted. From 9 Nov to 10 Dec 2026 every USDC transfer into a StaqHub v2
  reserve came from an `allocate`.
- Reserves of the v1 hub (`0x8532…b55C`) are not shown; the dashboard reads
  the v2 hub only.
