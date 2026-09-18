import { createPublicClient, fallback, http } from "viem";
import { base } from "viem/chains";

export interface ClientConfig {
  /** At least two RPC URLs. Disagreement or outage must not become a guess. */
  readonly rpcUrls: readonly string[];
  readonly timeoutMs?: number;
}

/**
 * A read-only Base client with a fallback transport.
 *
 * RPC URLs frequently carry API keys, so they are never logged, never returned
 * from an endpoint, and never included in an error message.
 */
export function createBaseClient(config: ClientConfig) {
  if (config.rpcUrls.length === 0) {
    throw new Error("createBaseClient: at least one RPC URL is required");
  }

  return createPublicClient({
    chain: base,
    transport: fallback(
      config.rpcUrls.map((url) =>
        http(url, { timeout: config.timeoutMs ?? 10_000, retryCount: 1 })
      ),
      { rank: false }
    ),
  });
}

/**
 * The concrete client type, inferred rather than widened to `PublicClient`.
 * Widening it loses the Base chain's transaction types (deposit transactions
 * among them) and produces confusing structural mismatches at every call site.
 */
export type BaseClient = ReturnType<typeof createBaseClient>;
