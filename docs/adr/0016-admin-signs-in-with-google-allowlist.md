# 0016. Admins sign in with Google, and an email list is checked on every request

- **Status:** Accepted
- **Date:** 2026-12-08
- **Supersedes:** the password lock in [0015](0015-admin-dashboard-locked-and-read-only.md). The rest of 0015 stands.
- **Applies to:** `apps/admin/lib/auth.js`, `apps/admin/lib/pages.js`, `apps/admin/functions/_middleware.js`, `apps/admin/functions/api/me.js`, `apps/admin/lib/auth.test.js`

## Context

The first admin site was locked by one shared password. A wrong guess waited
1.2 s, with no limit per IP, so the password was the whole defence and anyone
could keep guessing. A shared secret also can't say who signed in, and taking
one person's access away meant changing it for everyone. Guap's admin had
already moved to Google sign-in checked against an email list (30 Oct 2026),
and it works.

## Decision

- **Google OpenID Connect, done in the middleware, with no library.**
  Authorization code flow with PKCE (S256), a random `state` and a random
  `nonce`. All three, plus the expiry, are sealed with an HMAC into a
  ten-minute `__Host-staq_admin_flow` cookie, so a callback only works in the
  browser that started it.
- **The ID token is verified, not just received.** Its RS256 signature is
  checked against Google's published keys. `alg: none` and other algorithms
  are refused. `iss`, `aud` (and `azp` when there are several audiences),
  `exp`, `iat` and the `nonce` are checked. The email must have
  `email_verified: true`.
- **`ADMIN_EMAILS` is the allowlist, checked on every request**, not only at
  sign-in. Removing an email ends that person's open session at once. The list
  is an environment variable, so access changes without a deploy.
- **The session cookie is `__Host-staq_admin`:** the email and issue time,
  HMAC-signed with `SESSION_SECRET`. It is HttpOnly and Secure, can only be set
  by this exact host, and lasts 12 hours. Changing `SESSION_SECRET` signs
  everyone out.
- **The cookies are `SameSite=Lax`, deliberately not `Strict`.** Google sends
  the browser back with a cross-site redirect. A `Strict` flow cookie would be
  missing on the callback, and a `Strict` session cookie would be missing on
  the redirect to `/` that follows, which loops people back to sign-in. The
  site has no write endpoints, so `Lax` gives nothing away. Sign-out is
  POST-only and checks `Origin`.
- **Every refusal says the same thing.** A verified Google account that is not
  on the list gets "Not on the admin list" whoever it is, so the page reveals
  nothing about who is.
- **It fails closed.** If `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
  `ADMIN_EMAILS` or a 32+ character `SESSION_SECRET` is missing, the site
  serves a 503 page and nothing else.
- **Not Cloudflare Access.** It would also work, but it moves the access rule
  into a dashboard that the repo and its tests can't see. This way the rule
  lives in code, with tests.

## Consequences

- No password exists, so there is nothing to brute force. Google's own
  protections, two-step verification included, apply to every admin.
- Sign-ins are logged as `admin_sign_in` with the email. Refusals and failures
  are logged without one.
- `apps/admin/lib/auth.test.js` pins this decision. It covers a forged
  signature, `alg: none`, an unknown key, another issuer, another client's
  token, expiry, a replayed nonce, an unverified email, a forged state, a
  callback from another browser, a refused code exchange, a non-admin, a
  removed admin's live session, and cross-site sign-out. A change here must
  keep every one of them passing.
