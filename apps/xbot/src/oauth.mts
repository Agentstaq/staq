import { createHmac, randomBytes } from "node:crypto";
import type { XCredentials } from "./config.mts";

/**
 * OAuth 1.0a request signing (HMAC-SHA1), as X documents it.
 *
 * Only query parameters and form-encoded body parameters are signed. JSON and
 * multipart bodies are not, which covers every call the bot makes.
 */

/** RFC 3986 encoding; encodeURIComponent leaves !'()* alone. */
export function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function authorizationHeader(
  method: string,
  url: string,
  creds: XCredentials,
  signedParams: Record<string, string> = {},
  nonce: string = randomBytes(16).toString("hex"),
  timestamp: string = Math.floor(Date.now() / 1000).toString()
): string {
  const parsed = new URL(url);
  const oauth: Record<string, string> = {
    oauth_consumer_key: creds.consumerKey,
    oauth_nonce: nonce,
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: timestamp,
    oauth_token: creds.token,
    oauth_version: "1.0",
  };

  const all: Array<[string, string]> = [
    ...Object.entries(oauth),
    ...Object.entries(signedParams),
    ...[...parsed.searchParams.entries()],
  ].map(([k, v]) => [percentEncode(k), percentEncode(v)]);
  all.sort(([ak, av], [bk, bv]) => (ak === bk ? (av < bv ? -1 : av > bv ? 1 : 0) : ak < bk ? -1 : 1));
  const paramString = all.map(([k, v]) => `${k}=${v}`).join("&");

  const baseUrl = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  const base = [method.toUpperCase(), percentEncode(baseUrl), percentEncode(paramString)].join("&");
  const key = `${percentEncode(creds.consumerSecret)}&${percentEncode(creds.tokenSecret)}`;
  const signature = createHmac("sha1", key).update(base).digest("base64");

  const header = { ...oauth, oauth_signature: signature };
  return (
    "OAuth " +
    Object.entries(header)
      .map(([k, v]) => `${percentEncode(k)}="${percentEncode(v)}"`)
      .join(", ")
  );
}
