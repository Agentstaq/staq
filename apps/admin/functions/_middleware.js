const COOKIE = "staq_admin";
const SESSION_SECONDS = 12 * 60 * 60;
const encoder = new TextEncoder();

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000",
};

function withHeaders(response) {
  const out = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) out.headers.set(name, value);
  return out;
}

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function sessionSecret(env) {
  return env.SESSION_SECRET || `staq-admin:${env.ADMIN_PASSWORD}`;
}

async function passwordMatches(env, given) {
  const secret = sessionSecret(env);
  const [a, b] = await Promise.all([hmac(secret, `pw:${given}`), hmac(secret, `pw:${env.ADMIN_PASSWORD}`)]);
  return sameText(a, b);
}

async function makeSession(env) {
  const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  return `${expires}.${await hmac(sessionSecret(env), `session:${expires}`)}`;
}

async function validSession(env, request) {
  const cookies = request.headers.get("Cookie") || "";
  const match = cookies.split(/;\s*/).find((part) => part.startsWith(`${COOKIE}=`));
  if (!match) return false;
  const [expires, signature] = match.slice(COOKIE.length + 1).split(".");
  if (!expires || !signature || Number(expires) < Date.now() / 1000) return false;
  return sameText(signature, await hmac(sessionSecret(env), `session:${expires}`));
}

function loginPage(message, status) {
  const note = message ? `<p class="err">${message}</p>` : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>STAQ Admin</title><link rel="icon" href="data:,"><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#FAF4E6;color:#08090B;font:16px/1.4 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
form{width:min(360px,calc(100vw - 32px));background:#FFFDF7;border:1px solid #E6DCC6;border-radius:20px;padding:28px;box-shadow:0 10px 40px rgba(8,9,11,.06)}
.lock{width:44px;height:44px;border-radius:12px;background:#08090B;display:grid;place-items:center;margin-bottom:18px}
h1{font-size:22px;margin:0 0 4px;letter-spacing:-.02em}p{margin:0 0 20px;color:#6B6558;font-size:14px}
input{width:100%;padding:13px 14px;border:1px solid #E6DCC6;border-radius:12px;font:inherit;background:#fff;outline:none}input:focus{border-color:#08090B}
button{width:100%;margin-top:12px;padding:13px;border:0;border-radius:12px;background:#08090B;color:#FAF4E6;font:600 15px/1 inherit;cursor:pointer}
.err{color:#B42318;margin:12px 0 0}
</style></head><body><form method="post" action="/login"><div class="lock"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#A4FF00" stroke-width="2.2" stroke-linecap="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></div><h1>STAQ Admin</h1><p>This page is locked. Enter the admin password.</p><input type="password" name="password" autocomplete="current-password" placeholder="Password" required autofocus><button type="submit">Unlock</button>${note}</form></body></html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  if (!env.ADMIN_PASSWORD) {
    return withHeaders(new Response("Admin is not configured.", { status: 503 }));
  }

  if (url.pathname === "/login" && request.method === "POST") {
    const form = await request.formData().catch(() => null);
    const given = form ? String(form.get("password") || "") : "";
    if (given && (await passwordMatches(env, given))) {
      const response = new Response(null, { status: 303, headers: { Location: "/" } });
      response.headers.append("Set-Cookie", `${COOKIE}=${await makeSession(env)}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Strict`);
      return withHeaders(response);
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
    return withHeaders(loginPage("Wrong password.", 401));
  }

  if (url.pathname === "/logout") {
    const response = new Response(null, { status: 303, headers: { Location: "/" } });
    response.headers.append("Set-Cookie", `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
    return withHeaders(response);
  }

  if (!(await validSession(env, request))) {
    if (url.pathname.startsWith("/api/")) {
      return withHeaders(new Response(JSON.stringify({ error: "locked" }), { status: 401, headers: { "Content-Type": "application/json" } }));
    }
    return withHeaders(loginPage("", 401));
  }

  return withHeaders(await context.next());
}
