# STAQ admin

Read-only dashboard for the team at **admin.agentstaq.xyz**. Admins sign in
with Google, and only emails on the admin list get in. Nothing on it can move
funds or change settings.

## Sections

| Key | Section | What it shows |
|---|---|---|
| 1 | Overview | Money held for savers; since-launch totals (reserves set up, wallets that saved, real saves, USD saved, active savers, last save); the same against the previous period; what is live right now; new reserves over time; saved and savers per day; a health summary |
| 2 | Savings | Every save with search and paging, how many carry the Base builder code, save sizes, a weekday-by-hour heatmap, top savers |
| 3 | Reserves | Every reserve, sortable, with its idle, Morpho and $DOZEN balances and totals; the STAQ fee and vault allowlist |
| 4 | Yield | Net APY now and over time, vault size, what reserves earn per year at today's rate and STAQ's share |
| 5 | Stocks | $DOZEN: whether automatic buys are on and which stocks have no onchain price, market price against NAV, volume, holders, weights against targets, stock saves |
| 6 | Token | $STAQ price, market cap, liquidity, 24h volume, buys and sells |
| 7 | System | API health and response time, which backend serves the API, Railway, StaqHub, Morpho, CI, operator gas, RPC lag, save history coverage, the AutoSave contract, your session |

Team wallets are listed in `site/js/team.js`. They count in every total, carry
a "Team" tag, and the main figures also say how many are outside the team.

The date range (7, 30, 90 days, all time) applies to every chart and figure
in the section. Every chart has a table view, keyboard focus and a hover
readout. The page follows the system's light or dark theme, which can be
overridden from the top bar, and it respects reduced motion. `R` refreshes.
The page also refreshes itself every minute.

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
   | `GITHUB_TOKEN` | no | fine-grained, repo `Agentstaq/staq`, Actions: read only | CI is read without a token, which GitHub limits by IP, so the card can say "No answer" |
   | `BASE_RPC_URL` | no | your own Base RPC, see "How data loads" | the public RPCs below |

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
the history, scan and cache tests (`lib/snapshot.test.js`) and the dashboard's
number tests (`site/js/metrics.test.js`).

## How data loads

`lib/history.js` ships with the site. It holds every StaqHub event from launch
to the block it names, each checked against its receipt. `/api/snapshot`
starts from it, so a page never waits for a scan and a new deploy never starts
over. See [ADR 0021](../../docs/adr/0021-admin-ships-its-history-and-only-reads-new-blocks.md).

A snapshot under a minute old is served as it is. An older one is served at
once and refreshed in the background, reading only the blocks since the last
one. If it has not caught up yet, the page says up to which time saves are
counted. Nothing is scanned in the browser.

New blocks come from `BASE_RPC_URL` if it is set (one URL, or several separated
by commas; it must accept batches and `eth_getLogs` over 50,000 blocks), then
`base-rpc.publicnode.com`, then `base.gateway.tenderly.co`. Prices come from
Bankr, GeckoTerminal and DexScreener. If one of them fails, its card says so
and keeps its last answer with its time.

To keep progress across regions, bind a KV namespace as `ADMIN_STORE` on the
`staq-admin` Pages project (Settings, Bindings). It's optional.

To bring the shipped history up to date by hand:

```sh
node apps/admin/scripts/history.mjs
```

It continues from the file, checks each new event against its receipt, and
refuses to save if anything is missing. `--check-all` checks every event again.
`--from-launch` rebuilds from the first block. The file is written only after
every check passes. Running it is optional: the server catches up by itself.

To see what the deployment is set to, open the project in Cloudflare
(Settings, Variables and secrets); the names are listed there even though the
values are hidden.

## Limits

- **Free RPCs can refuse.** Base makes about 432,000 blocks a day. If every
  RPC refuses, the counts stay at the last block read and the page says so.
  If only Tenderly answers, each refresh reads roughly 150,000 to 300,000 blocks (batches
  over 5 calls are refused), so a site nobody opened for a week needs several
  refreshes. An open page keeps asking until it has caught up.
- **A save is a `StaqHub.allocate` of at least $0.001.** Setting up a reserve
  allocates 0.000001 USDC, and that is left out.
- **USDC a wallet sent straight to its own reserve is not a save.** It
  happened until early November 2026, and the Overview gives it as its own figure.
- **Yield already withdrawn is not counted.** Only what reserves hold now is read.
- **Signed rules, reported trades and skipped saves are not shown.** They live
  in the API's private database, and the API has no endpoint for them.
- Reserves of the v1 hub (`0x8532…b55C`) are not shown; the dashboard reads
  the v2 hub only.
