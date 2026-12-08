export const SESSION_COOKIE = "__Host-staq_admin";
export const FLOW_COOKIE = "__Host-staq_admin_flow";
export const SESSION_SECONDS = 12 * 60 * 60;
export const FLOW_SECONDS = 10 * 60;
export const CLOCK_SKEW_SECONDS = 60;

export const GOOGLE = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  keys: "https://www.googleapis.com/oauth2/v3/certs",
  issuers: ["https://accounts.google.com", "accounts.google.com"],
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytesToB64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64UrlToBytes(text) {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export const textToB64Url = (text) => bytesToB64Url(encoder.encode(text));
export const b64UrlToText = (text) => decoder.decode(b64UrlToBytes(text));

export function randomToken(bytes = 32) {
  return bytesToB64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256B64Url(text) {
  return bytesToB64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text))));
}

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return bytesToB64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message))));
}

export function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function parseAdminEmails(raw) {
  return [
    ...new Set(
      String(raw || "")
        .split(/[,\s]+/)
        .map((email) => email.trim().toLowerCase())
        .filter((email) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)),
    ),
  ];
}

export function isAdminEmail(allowed, email) {
  return typeof email === "string" && allowed.includes(email.trim().toLowerCase());
}

export function missingConfig(env) {
  const missing = [];
  if (!env.GOOGLE_CLIENT_ID) missing.push("GOOGLE_CLIENT_ID");
  if (!env.GOOGLE_CLIENT_SECRET) missing.push("GOOGLE_CLIENT_SECRET");
  if (!parseAdminEmails(env.ADMIN_EMAILS).length) missing.push("ADMIN_EMAILS");
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) missing.push("SESSION_SECRET (32+ characters)");
  return missing;
}

export async function sealSession(secret, email, issuedAt) {
  const normalized = email.trim().toLowerCase();
  const mac = await hmac(secret, `staq-admin-session|${normalized}|${issuedAt}`);
  return `${textToB64Url(normalized)}.${issuedAt}.${mac}`;
}

export async function openSession(secret, allowed, value, now) {
  if (!value || !secret) return null;
  const parts = value.split(".");
  if (parts.length !== 3) return null;
  const [encoded, issued, mac] = parts;
  let email;
  try {
    email = b64UrlToText(encoded);
  } catch {
    return null;
  }
  const issuedAt = Number(issued);
  if (!Number.isInteger(issuedAt)) return null;
  if (issuedAt > now + CLOCK_SKEW_SECONDS || now - issuedAt > SESSION_SECONDS) return null;
  if (!sameText(mac, await hmac(secret, `staq-admin-session|${email}|${issuedAt}`))) return null;
  if (!isAdminEmail(allowed, email)) return null;
  return { email, issuedAt, expiresAt: issuedAt + SESSION_SECONDS };
}

export async function sealFlow(secret, flow) {
  const body = textToB64Url(JSON.stringify(flow));
  return `${body}.${await hmac(secret, `staq-admin-flow|${body}`)}`;
}

export async function openFlow(secret, value, now) {
  if (!value || !secret) return null;
  const [body, mac, extra] = value.split(".");
  if (!body || !mac || extra !== undefined) return null;
  if (!sameText(mac, await hmac(secret, `staq-admin-flow|${body}`))) return null;
  let flow;
  try {
    flow = JSON.parse(b64UrlToText(body));
  } catch {
    return null;
  }
  if (!flow || typeof flow.state !== "string" || typeof flow.verifier !== "string" || typeof flow.nonce !== "string") return null;
  if (!Number.isInteger(flow.expiresAt) || flow.expiresAt < now) return null;
  return flow;
}

export async function startFlow(now) {
  const verifier = randomToken(48);
  return {
    state: randomToken(),
    nonce: randomToken(),
    verifier,
    challenge: await sha256B64Url(verifier),
    expiresAt: now + FLOW_SECONDS,
  };
}

export function authorizeUrl({ clientId, redirectUri, flow }) {
  const url = new URL(GOOGLE.authorize);
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email",
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: flow.challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
    access_type: "online",
  }).toString();
  return url.toString();
}

export function decodeJwt(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new SignInError("malformed_token");
  try {
    return {
      header: JSON.parse(b64UrlToText(parts[0])),
      claims: JSON.parse(b64UrlToText(parts[1])),
      signed: encoder.encode(`${parts[0]}.${parts[1]}`),
      signature: b64UrlToBytes(parts[2]),
    };
  } catch {
    throw new SignInError("malformed_token");
  }
}

export class SignInError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export async function verifyIdToken(token, { keys, clientId, nonce, now }) {
  const { header, claims, signed, signature } = decodeJwt(token);
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new SignInError("bad_algorithm");
  const jwk = keys.find((key) => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) throw new SignInError("unknown_key");
  const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, signed))) throw new SignInError("bad_signature");
  if (!GOOGLE.issuers.includes(claims.iss)) throw new SignInError("bad_issuer");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(clientId)) throw new SignInError("bad_audience");
  if (audiences.length > 1 && claims.azp !== clientId) throw new SignInError("bad_audience");
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SECONDS < now) throw new SignInError("expired");
  if (typeof claims.iat !== "number" || claims.iat - CLOCK_SKEW_SECONDS > now) throw new SignInError("expired");
  if (!sameText(String(claims.nonce || ""), nonce)) throw new SignInError("bad_nonce");
  if (claims.email_verified !== true || typeof claims.email !== "string") throw new SignInError("unverified_email");
  return { email: claims.email.trim().toLowerCase() };
}

export function readCookie(header, name) {
  for (const part of String(header || "").split(/;\s*/)) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at) === name) return part.slice(at + 1);
  }
  return null;
}

export function cookie(name, value, maxAge) {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}
