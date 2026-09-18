/**
 * JSON encoding for money.
 *
 * bigints are serialised as decimal strings, never as JavaScript numbers. A
 * wei amount above 2^53 loses precision as a number, silently, and the agent
 * would then sign a transaction for an amount nobody computed.
 */
export function encode<T>(value: T): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(encode);
  if (value instanceof Date) return value.toISOString();

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, encode(entry)])
    );
  }

  return value;
}

/** Stable machine-readable error bodies. No stack traces, no provider URLs. */
export function errorBody(code: string, detail?: string) {
  return detail === undefined ? { error: code } : { error: code, detail };
}
