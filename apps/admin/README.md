# STAQ admin

Read-only dashboard for the team at **admin.agentstaq.xyz**. Locked behind a
password; nothing on it can move funds or change settings.

## What it shows

- **Savings activity:** every `Allocated` event on StaqHub, read from Base in
  the browser: total saved, saves, unique savers, weekly active savers, saves
  per day, top savers, latest saves.
- **Reserves and yield:** every reserve seen in StaqHub events: idle USDC,
  value in the Morpho vault, yield earned, live Morpho APY, STAQ's fee on gains.
- **System health:** public API, Railway, which backend is serving
  `api.agentstaq.xyz`, StaqHub address, operator gas, Base RPC, CI on master.
- **Stocks Maxxing:** the index from `GET /v1/stocks`.

## How the lock works

`functions/_middleware.js` runs on Cloudflare before anything is served.
Without a valid session cookie every path returns the password page (or 401 on
`/api/*`), so the dashboard code and data are never sent to a stranger. The
cookie is signed, HttpOnly, Secure, SameSite=Strict and lasts 12 hours. A wrong
password waits 1.2 s. If `ADMIN_PASSWORD` is not set, the site refuses to serve.

## Setup (once)

1. Cloudflare dashboard → Workers & Pages → create a Pages project named
   `staq-admin` (Direct Upload).
2. Project → Settings → Variables and secrets (Production), add as **secrets**:
   - `ADMIN_PASSWORD` (required): a long password.
   - `RAILWAY_HEALTH_URL` (optional): Railway's `/v1/health` URL.
   - `GITHUB_TOKEN` (optional): fine-grained token, repo `Agentstaq/staq`,
     Actions: read only. Shows CI on master.
   - `SESSION_SECRET` (optional): set it to sign sessions with a separate key.
3. Project → Custom domains → add `admin.agentstaq.xyz`.
4. Merge to master; `.github/workflows/deploy-admin.yml` deploys it with the
   same Cloudflare secrets the site already uses.

Changing `ADMIN_PASSWORD` signs everyone out.

## Limits

- History comes from the free Base RPC, which does not serve blocks before
  about 1 Oct 2026. Saves between StaqHub going live (19 Sep 2026, block
  51,522,161) and then are not counted. The page says so.
- Only saves that go through StaqHub `allocate` are counted. A plain USDC
  transfer straight into a reserve does not emit `Allocated`.
