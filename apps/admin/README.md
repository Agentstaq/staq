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
Without a valid session, every path returns the sign-in page (or 401 on
`/api/*`), so no dashboard code or data reaches a stranger.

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

   | Name | Required | Value |
   |---|---|---|
   | `GOOGLE_CLIENT_ID` | yes | from step 1 |
   | `GOOGLE_CLIENT_SECRET` | yes | from step 1 |
   | `ADMIN_EMAILS` | yes | comma-separated Google emails, e.g. `a@gmail.com, b@gmail.com` |
   | `SESSION_SECRET` | yes | 32+ random characters (`openssl rand -base64 48`) |
   | `RAILWAY_HEALTH_URL` | no | Railway's `/v1/health` URL, to check Railway directly |
   | `GITHUB_TOKEN` | no | fine-grained, repo `Agentstaq/staq`, Actions: read only. Shows CI |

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

## Limits

- History comes from the free Base RPC, which does not serve blocks before
  about 1 Oct 2026. Saves between StaqHub going live (19 Sep 2026, block
  51,522,161) and then are not counted. The System section says so.
- Only saves that go through StaqHub `allocate` are counted. A plain USDC
  transfer straight into a reserve does not emit `Allocated`.
