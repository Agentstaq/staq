import {
  FLOW_COOKIE,
  GOOGLE,
  SESSION_COOKIE,
  SESSION_SECONDS,
  SignInError,
  authorizeUrl,
  cookie,
  isAdminEmail,
  missingConfig,
  openFlow,
  openSession,
  parseAdminEmails,
  readCookie,
  sealFlow,
  sealSession,
  startFlow,
  verifyIdToken,
} from "../lib/auth.js";
import { notConfiguredPage, signInPage } from "../lib/pages.js";

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' data:",
    "connect-src 'self' https://base-rpc.publicnode.com",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; "),
};

const nowSeconds = () => Math.floor(Date.now() / 1000);

function secure(response) {
  const out = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) out.headers.set(name, value);
  return out;
}

function redirect(location, cookies = []) {
  const response = new Response(null, { status: 303, headers: { Location: location } });
  for (const value of cookies) response.headers.append("Set-Cookie", value);
  return response;
}

function signInRedirect(notice, cookies = []) {
  return redirect(`/auth/signin?notice=${encodeURIComponent(notice)}`, cookies);
}

async function googleKeys() {
  const response = await fetch(GOOGLE.keys, { cf: { cacheTtl: 3600, cacheEverything: true } });
  if (!response.ok) throw new SignInError("keys_unavailable");
  const body = await response.json();
  return Array.isArray(body.keys) ? body.keys : [];
}

async function exchangeCode(env, code, verifier, redirectUri) {
  const response = await fetch(GOOGLE.token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body.id_token !== "string") throw new SignInError("exchange_failed");
  return body.id_token;
}

async function beginSignIn(env, url) {
  const flow = await startFlow(nowSeconds());
  const location = authorizeUrl({ clientId: env.GOOGLE_CLIENT_ID, redirectUri: `${url.origin}/auth/callback`, flow });
  const sealed = await sealFlow(env.SESSION_SECRET, { state: flow.state, nonce: flow.nonce, verifier: flow.verifier, expiresAt: flow.expiresAt });
  return redirect(location, [cookie(FLOW_COOKIE, sealed, 600)]);
}

async function finishSignIn(env, request, url, allowed) {
  const clearFlow = cookie(FLOW_COOKIE, "", 0);
  const now = nowSeconds();
  if (url.searchParams.get("error")) return signInRedirect("cancelled", [clearFlow]);
  const flow = await openFlow(env.SESSION_SECRET, readCookie(request.headers.get("Cookie"), FLOW_COOKIE), now);
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  if (!flow) return signInRedirect("expired", [clearFlow]);
  if (state !== flow.state || !code) return signInRedirect("failed", [clearFlow]);
  try {
    const idToken = await exchangeCode(env, code, flow.verifier, `${url.origin}/auth/callback`);
    const { email } = await verifyIdToken(idToken, { keys: await googleKeys(), clientId: env.GOOGLE_CLIENT_ID, nonce: flow.nonce, now });
    if (!isAdminEmail(allowed, email)) {
      console.log(JSON.stringify({ event: "admin_sign_in_refused", at: new Date().toISOString() }));
      const refused = signInPage({ notice: "not_admin", email, status: 403 });
      refused.headers.append("Set-Cookie", clearFlow);
      return refused;
    }
    console.log(JSON.stringify({ event: "admin_sign_in", email, at: new Date().toISOString() }));
    return redirect("/", [clearFlow, cookie(SESSION_COOKIE, await sealSession(env.SESSION_SECRET, email, now), SESSION_SECONDS)]);
  } catch (error) {
    console.log(JSON.stringify({ event: "admin_sign_in_failed", reason: error instanceof SignInError ? error.code : "unexpected", at: new Date().toISOString() }));
    return signInRedirect("failed", [clearFlow]);
  }
}

function postedFromThisSite(request, url) {
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite) return fetchSite === "same-origin";
  const origin = request.headers.get("Origin");
  return !origin || origin === url.origin;
}

async function route(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const missing = missingConfig(env);
  if (missing.length) return notConfiguredPage(missing);
  const allowed = parseAdminEmails(env.ADMIN_EMAILS);

  if (url.pathname === "/auth/google" && request.method === "GET") return beginSignIn(env, url);
  if (url.pathname === "/auth/callback" && request.method === "GET") return finishSignIn(env, request, url, allowed);
  if (url.pathname === "/auth/signout") {
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
    if (!postedFromThisSite(request, url)) return new Response("Forbidden", { status: 403 });
    return signInRedirect("signed_out", [cookie(SESSION_COOKIE, "", 0)]);
  }
  if (url.pathname === "/auth/signin") return signInPage({ notice: url.searchParams.get("notice") });

  const session = await openSession(env.SESSION_SECRET, allowed, readCookie(request.headers.get("Cookie"), SESSION_COOKIE), nowSeconds());
  if (!session) {
    if (url.pathname.startsWith("/api/")) {
      return new Response(JSON.stringify({ error: "Sign in again." }), { status: 401, headers: { "Content-Type": "application/json" } });
    }
    return signInPage({});
  }
  context.data.admin = session;
  return context.next();
}

export async function onRequest(context) {
  return secure(await route(context));
}
