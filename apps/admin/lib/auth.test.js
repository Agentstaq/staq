import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

import { FLOW_COOKIE, SESSION_COOKIE, SESSION_SECONDS, openSession, parseAdminEmails, sealSession, textToB64Url, bytesToB64Url, verifyIdToken } from "./auth.js";
import { onRequest } from "../functions/_middleware.js";

const CLIENT_ID = "staq-admin.apps.googleusercontent.com";
const SECRET = "s".repeat(48);
const ENV = { GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: "client-secret", ADMIN_EMAILS: "fareed@agentstaq.xyz, Kabeer@AgentStaq.xyz", SESSION_SECRET: SECRET };
const ORIGIN = "https://admin.agentstaq.xyz";
const now = () => Math.floor(Date.now() / 1000);

const { privateKey, publicKey } = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const publicJwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "google-key-1" };
const { privateKey: strangerKey } = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);

async function idToken(claims, { key = privateKey, header = { alg: "RS256", kid: "google-key-1", typ: "JWT" } } = {}) {
  const body = `${textToB64Url(JSON.stringify(header))}.${textToB64Url(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body));
  return `${body}.${bytesToB64Url(new Uint8Array(signature))}`;
}

const goodClaims = (nonce, overrides = {}) => ({
  iss: "https://accounts.google.com",
  aud: CLIENT_ID,
  sub: "1234567890",
  email: "fareed@agentstaq.xyz",
  email_verified: true,
  nonce,
  iat: now(),
  exp: now() + 3600,
  ...overrides,
});

describe("verifyIdToken", () => {
  const options = (overrides = {}) => ({ keys: [publicJwk], clientId: CLIENT_ID, nonce: "n-1", now: now(), ...overrides });

  test("accepts a Google token for this client and returns the email in lower case", async () => {
    const token = await idToken(goodClaims("n-1", { email: "Fareed@AgentStaq.xyz" }));
    assert.deepEqual(await verifyIdToken(token, options()), { email: "fareed@agentstaq.xyz" });
  });

  const refusals = [
    ["a token signed by another key", { key: strangerKey }, {}, "bad_signature"],
    ["an unsigned token", { header: { alg: "none", kid: "google-key-1" } }, {}, "bad_algorithm"],
    ["a key Google never published", { header: { alg: "RS256", kid: "other" } }, {}, "unknown_key"],
    ["another issuer", {}, { iss: "https://evil.example" }, "bad_issuer"],
    ["another app's client id", {}, { aud: "someone-else.apps.googleusercontent.com" }, "bad_audience"],
    ["an expired token", {}, { exp: now() - 3600 }, "expired"],
    ["a token issued in the future", {}, { iat: now() + 3600 }, "expired"],
    ["a replayed nonce", {}, { nonce: "n-2" }, "bad_nonce"],
    ["an unverified email", {}, { email_verified: false }, "unverified_email"],
  ];
  for (const [name, signing, claims, code] of refusals) {
    test(`refuses ${name}`, async () => {
      const token = await idToken(goodClaims("n-1", claims), signing);
      await assert.rejects(verifyIdToken(token, options()), (error) => error.code === code);
    });
  }
});

describe("sessions", () => {
  const allowed = parseAdminEmails(ENV.ADMIN_EMAILS);

  test("the allowlist is trimmed, lower-cased and ignores junk", () => {
    assert.deepEqual(parseAdminEmails(" A@x.io,,b@y.io\nnot-an-email a@x.io "), ["a@x.io", "b@y.io"]);
  });

  test("a sealed session opens for an admin until it expires", async () => {
    const issuedAt = now();
    const value = await sealSession(SECRET, "Kabeer@agentstaq.xyz", issuedAt);
    assert.equal((await openSession(SECRET, allowed, value, issuedAt + 60)).email, "kabeer@agentstaq.xyz");
    assert.equal(await openSession(SECRET, allowed, value, issuedAt + SESSION_SECONDS + 1), null);
  });

  test("removing an email from the list closes its open session at once", async () => {
    const value = await sealSession(SECRET, "kabeer@agentstaq.xyz", now());
    assert.equal(await openSession(SECRET, parseAdminEmails("fareed@agentstaq.xyz"), value, now()), null);
  });

  test("a session cannot be forged, re-pointed or signed with another secret", async () => {
    const value = await sealSession(SECRET, "fareed@agentstaq.xyz", now());
    const [, issued, mac] = value.split(".");
    assert.equal(await openSession(SECRET, allowed, `${textToB64Url("kabeer@agentstaq.xyz")}.${issued}.${mac}`, now()), null);
    assert.equal(await openSession("t".repeat(48), allowed, value, now()), null);
    assert.equal(await openSession(SECRET, allowed, "garbage", now()), null);
  });
});

describe("the middleware", () => {
  let google;
  beforeEach(() => {
    google = { token: null, exchanges: [] };
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith("https://www.googleapis.com/oauth2/v3/certs")) return Response.json({ keys: [publicJwk] });
      if (String(url) === "https://oauth2.googleapis.com/token") {
        google.exchanges.push(Object.fromEntries(new URLSearchParams(init.body)));
        return google.token ? Response.json({ id_token: google.token }) : Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      throw new Error(`unexpected fetch ${url}`);
    };
  });

  async function call(path, { method = "GET", cookies = {}, env = ENV, headers = {} } = {}) {
    const cookieHeader = Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join("; ");
    const request = new Request(`${ORIGIN}${path}`, { method, headers: { ...(cookieHeader ? { Cookie: cookieHeader } : {}), ...headers } });
    let served = false;
    const context = { request, env, data: {}, next: async () => ((served = true), new Response("dashboard")) };
    const response = await onRequest(context);
    const setCookies = Object.fromEntries(response.headers.getSetCookie().map((line) => [line.slice(0, line.indexOf("=")), line]));
    return { response, served, context, setCookies, cookieValue: (name) => setCookies[name]?.split(";")[0].slice(name.length + 1) };
  }

  async function signIn(claims = {}, env = ENV) {
    const start = await call("/auth/google", { env });
    const location = new URL(start.response.headers.get("Location"));
    const flow = start.cookieValue(FLOW_COOKIE);
    google.token = await idToken(goodClaims(location.searchParams.get("nonce"), claims));
    const callback = await call(`/auth/callback?state=${location.searchParams.get("state")}&code=auth-code`, { cookies: { [FLOW_COOKIE]: flow }, env });
    return { start, location, callback };
  }

  test("refuses to serve anything until sign-in is configured", async () => {
    const { response, served } = await call("/", { env: { ADMIN_EMAILS: "fareed@agentstaq.xyz" } });
    assert.equal(response.status, 503);
    assert.equal(served, false);
  });

  test("a stranger gets the sign-in page and the API answers 401, with no dashboard served", async () => {
    const page = await call("/");
    assert.equal(page.response.status, 401);
    assert.match(await page.response.text(), /Continue with Google/);
    assert.equal(page.served, false);
    const api = await call("/api/snapshot");
    assert.equal(api.response.status, 401);
    assert.equal(api.served, false);
  });

  test("sign-in sends Google a PKCE challenge, state and nonce, and nothing secret", async () => {
    const { response, setCookies } = await call("/auth/google");
    const location = new URL(response.headers.get("Location"));
    assert.equal(location.origin + location.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(location.searchParams.get("code_challenge_method"), "S256");
    assert.equal(location.searchParams.get("redirect_uri"), `${ORIGIN}/auth/callback`);
    for (const field of ["state", "nonce", "code_challenge"]) assert.ok(location.searchParams.get(field).length >= 40);
    assert.equal(location.searchParams.get("client_secret"), null);
    assert.match(setCookies[FLOW_COOKIE], /HttpOnly; Secure; SameSite=Lax/);
  });

  test("an admin signs in, gets a Lax session cookie, and the dashboard opens", async () => {
    const { callback } = await signIn();
    assert.equal(callback.response.status, 303);
    assert.equal(callback.response.headers.get("Location"), "/");
    assert.match(callback.setCookies[SESSION_COOKIE], /HttpOnly; Secure; SameSite=Lax/);
    assert.match(callback.setCookies[FLOW_COOKIE], /Max-Age=0/);
    assert.equal(google.exchanges[0].code_verifier.length >= 43, true);
    const home = await call("/", { cookies: { [SESSION_COOKIE]: callback.cookieValue(SESSION_COOKIE) } });
    assert.equal(home.served, true);
    assert.equal(home.context.data.admin.email, "fareed@agentstaq.xyz");
    assert.equal(home.response.headers.get("X-Frame-Options"), "DENY");
    assert.match(home.response.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  });

  test("a verified Google account that is not on the list gets no session", async () => {
    const { callback } = await signIn({ email: "someone@gmail.com" });
    assert.equal(callback.response.status, 403);
    assert.equal(callback.setCookies[SESSION_COOKIE], undefined);
    assert.match(await callback.response.text(), /Not on the admin list/);
  });

  test("a callback whose state does not match the browser's flow is refused", async () => {
    const start = await call("/auth/google");
    const flow = start.cookieValue(FLOW_COOKIE);
    const callback = await call("/auth/callback?state=forged&code=auth-code", { cookies: { [FLOW_COOKIE]: flow } });
    assert.equal(callback.response.headers.get("Location"), "/auth/signin?notice=failed");
    assert.equal(callback.setCookies[SESSION_COOKIE], undefined);
    assert.equal(google.exchanges.length, 0);
  });

  test("a callback with no flow cookie, as from another browser, is refused", async () => {
    const callback = await call("/auth/callback?state=anything&code=auth-code");
    assert.equal(callback.response.headers.get("Location"), "/auth/signin?notice=expired");
    assert.equal(google.exchanges.length, 0);
  });

  test("a code Google refuses to exchange signs nobody in", async () => {
    const start = await call("/auth/google");
    const location = new URL(start.response.headers.get("Location"));
    const callback = await call(`/auth/callback?state=${location.searchParams.get("state")}&code=used`, { cookies: { [FLOW_COOKIE]: start.cookieValue(FLOW_COOKIE) } });
    assert.equal(callback.response.headers.get("Location"), "/auth/signin?notice=failed");
    assert.equal(callback.setCookies[SESSION_COOKIE], undefined);
  });

  test("cancelling at Google lands on a calm sign-in page", async () => {
    const callback = await call("/auth/callback?error=access_denied");
    assert.equal(callback.response.headers.get("Location"), "/auth/signin?notice=cancelled");
  });

  test("sign-out only answers a same-site POST and clears the session", async () => {
    assert.equal((await call("/auth/signout")).response.status, 405);
    assert.equal((await call("/auth/signout", { method: "POST", headers: { Origin: "https://evil.example" } })).response.status, 403);
    const out = await call("/auth/signout", { method: "POST", headers: { Origin: ORIGIN } });
    assert.match(out.setCookies[SESSION_COOKIE], /Max-Age=0/);
  });

  test("sign-out works from our own page, which sends Origin: null under no-referrer", async () => {
    const own = await call("/auth/signout", { method: "POST", headers: { Origin: "null", "Sec-Fetch-Site": "same-origin" } });
    assert.match(own.setCookies[SESSION_COOKIE], /Max-Age=0/);
    const framed = await call("/auth/signout", { method: "POST", headers: { Origin: "null", "Sec-Fetch-Site": "cross-site" } });
    assert.equal(framed.response.status, 403);
  });

  test("taking an admin off the list locks their live session out", async () => {
    const { callback } = await signIn();
    const session = callback.cookieValue(SESSION_COOKIE);
    const after = await call("/api/snapshot", { cookies: { [SESSION_COOKIE]: session }, env: { ...ENV, ADMIN_EMAILS: "kabeer@agentstaq.xyz" } });
    assert.equal(after.response.status, 401);
    assert.equal(after.served, false);
  });
});
