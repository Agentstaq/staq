/**
 * A loggable description of an unknown error, with secrets taken out.
 *
 * Error messages from RPC and signing clients often embed the request URL, and
 * provider URLs often carry an API key in their path or query. Logging only
 * `error.name` (as before) kept those out, but also threw away the one line
 * that says what went wrong. This keeps the message and strips the parts that
 * can hold credentials.
 */
export function describeError(error: unknown): { name: string; message: string; cause?: string } {
  if (!(error instanceof Error)) return { name: typeof error, message: redact(String(error)) };

  const short = (error as { shortMessage?: unknown }).shortMessage;
  const message = redact(typeof short === "string" && short ? short : error.message).slice(0, 500);

  const cause = (error as { cause?: unknown }).cause;
  const causeText =
    cause instanceof Error ? `${cause.name}: ${redact(cause.message).slice(0, 300)}` : undefined;

  return causeText ? { name: error.name, message, cause: causeText } : { name: error.name, message };
}

export function redact(text: string): string {
  return (
    text
      // Any URL: provider endpoints are where keys usually hide.
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi, "<url>")
      // Bearer tokens and key=value style secrets.
      .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 <redacted>")
      .replace(/\b(api[-_]?key|token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1$2<redacted>")
      // Long opaque runs. The signing path handles key shares, and an error
      // from it could echo them; a private key is 64 hex characters. This also
      // hides 32-byte hashes, which is an acceptable cost for a log line.
      .replace(/\b(0x)?[0-9a-f]{64,}\b/gi, "<hex>")
      .replace(/[A-Za-z0-9+/_-]{80,}={0,2}/g, "<blob>")
  );
}
