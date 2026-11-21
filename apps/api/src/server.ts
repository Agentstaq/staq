import { serve } from "@hono/node-server";
import { BaseAdapter } from "@staq/chains";
import { isSkip } from "@staq/core";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDb, migrate } from "./db/client.ts";
import { Repos } from "./db/repos.ts";
import { ReadOnlySignerFactory, ReserveService } from "./reserve/service.ts";
import { DynamicOperatorSignerFactory } from "./reserve/dynamicFactory.ts";
import { createDynamicSigningClient, EnvKeyShareStore } from "@staq/reserve";
import type { SignerFactory } from "./reserve/service.ts";
import type { Address, PublicClient } from "viem";
import { describeError } from "./http/describeError.ts";

/** A configuration problem, whose message is safe to log: it names no secret. */
class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * Build the operator signer factory.
 *
 * Separate from `main` so a misconfigured operator produces one clear error
 * rather than a stack trace from inside the SDK. It refuses rather than
 * degrading: a deployment that says it can sign and then cannot is worse than
 * one that says it cannot, because the first is only discovered when a user's
 * deposit silently never happens.
 */
async function createOperatorSignerFactory(
  config: ReturnType<typeof loadConfig>,
  adapter: BaseAdapter
): Promise<DynamicOperatorSignerFactory> {
  let walletMetadata: { accountAddress: Address };
  try {
    walletMetadata = JSON.parse(config.env.DYNAMIC_OPERATOR_WALLET!);
  } catch {
    throw new ConfigError("DYNAMIC_OPERATOR_WALLET is not valid JSON");
  }

  if (!walletMetadata?.accountAddress) {
    throw new ConfigError("DYNAMIC_OPERATOR_WALLET has no accountAddress");
  }

  const keyShares = new EnvKeyShareStore({
    sharesJson: config.env.DYNAMIC_OPERATOR_KEY_SHARES!,
    ...(config.env.DYNAMIC_WALLET_PASSWORD === undefined
      ? {}
      : { password: config.env.DYNAMIC_WALLET_PASSWORD }),
  });

  const client = await createDynamicSigningClient(config.env.DYNAMIC_ENVIRONMENT_ID!);

  return new DynamicOperatorSignerFactory({
    client,
    authToken: config.env.DYNAMIC_AUTH_TOKEN!,
    walletMetadata,
    keyShares,
    publicClient: adapter.client as unknown as PublicClient,
    rpcUrl: config.rpcUrls[0]!,
  });
}

/**
 * Boot.
 *
 * Pinned addresses are verified against the chain before the server accepts
 * traffic: a process that cannot confirm what USDC is has no business quoting
 * savings.
 */
async function main() {
  const config = loadConfig();

  const db = createDb(config.env.DATABASE_URL);
  await migrate(db);

  if (!config.hubAddress) {
    // Not fatal: rules and reads still work. But say so loudly, because the
    // symptom otherwise is every quote skipping with no reason a user can see.
    console.warn(
      JSON.stringify({ event: "hub_address_missing", detail: "quotes will refuse to allocate" })
    );
  }

  const adapter = new BaseAdapter({
    rpcUrls: config.rpcUrls,
    // The hub is STAQ's own address on this chain. Each caller's reserve is
    // added per request, since every wallet has a different one.
    staqAddresses: config.hubAddress ? [config.hubAddress] : [],
    ...(config.hubAddress === undefined ? {} : { hubAddress: config.hubAddress }),
    ...(config.indexAddress === undefined ? {} : { indexTokens: [config.indexAddress] }),
  });

  const pinned = await adapter.verifyPinnedAddresses();
  if (!pinned.ok) {
    console.error(JSON.stringify({ event: "pinned_address_check_failed", problems: pinned.problems }));
    if (config.env.NODE_ENV === "production") process.exit(1);
  }
  if (config.indexAddress !== undefined) {
    const staqIndex = await adapter.staqIndexPool(config.indexAddress, config.indexSalt);
    if (isSkip(staqIndex)) {
      console.error(JSON.stringify({ event: "staq_index_check_failed", index: config.indexAddress, problem: staqIndex.detail }));
    }
  }

  const repos = new Repos(db);

  // Signing is opt-in. Without the operator wallet the service still verifies
  // transactions, quotes saves and reports balances; it simply cannot move
  // anything, which is the right default for a process that does not need to.
  // A broken operator must not take the service down with it. Saving and
  // claiming do not involve the operator at all, and refusing to boot would
  // stop a user reaching their own money because a *yield* credential was
  // malformed. So it degrades, loudly, and `/v1/health` stops claiming it can
  // sign. That is the honest failure: available, and visibly without yield.
  let signers: SignerFactory = new ReadOnlySignerFactory();
  let signingAvailable = false;

  if (config.canSign) {
    try {
      signers = await createOperatorSignerFactory(config, adapter);
      signingAvailable = true;
    } catch (error: unknown) {
      console.error(
        JSON.stringify({
          event: "operator_unavailable",
          detail: "yield deposits are disabled; saving and claiming are unaffected",
          reason: error instanceof ConfigError ? error.message : (error as Error)?.name,
        })
      );
    }
  }

  const reserveService = new ReserveService({
    adapter,
    repos,
    signers,
    maxPerTxUsdMicros: config.maxPerTxUsdMicros,
    maxPerDayUsdMicros: config.maxPerDayUsdMicros,
    minGasBufferWei: config.minGasBufferWei,
    yieldTrigger: { kind: "threshold", minIdleUsdMicros: config.yieldMinIdleUsdMicros },
    ...(config.indexAddress === undefined ? {} : { indexAddress: config.indexAddress }),
  });

  const app = createApp({ config, adapter, repos, reserveService, signingAvailable });

  // Sweep spent and expired nonces. `/v1/auth/nonce` is unauthenticated, so
  // the table is the one thing an anonymous caller can make grow without
  // bound. `unref` so the timer never holds the process open on shutdown.
  const sweep = async () => {
    try {
      const removed = await repos.pruneNonces();
      if (removed > 0) console.log(JSON.stringify({ event: "nonces_pruned", removed }));
    } catch (error: unknown) {
      // A failed sweep is not worth refusing traffic over: the next one runs
      // in a few minutes and nothing about correctness depends on it.
      console.error(
        JSON.stringify({ event: "nonce_sweep_failed", error: error instanceof Error ? error.name : "unknown" })
      );
    }
  };
  await sweep();
  setInterval(sweep, config.env.NONCE_SWEEP_SECONDS * 1_000).unref();

  serve({ fetch: app.fetch, port: config.env.PORT });
  console.log(
    JSON.stringify({
      event: "listening",
      port: config.env.PORT,
      custody: config.env.RESERVE_CUSTODY,
      signing: signingAvailable,
    })
  );
}

main().catch((error: unknown) => {
  // `ConfigError` messages are written here and name no secrets, so they are
  // printed. Anything else goes through `describeError`, which keeps the
  // message but strips URLs (connection strings included), tokens and
  // key-length hex: a crashloop whose only log line is the word "Error" costs
  // more than it protects.
  console.error(
    JSON.stringify({
      event: "boot_failed",
      error: error instanceof ConfigError ? error.message : describeError(error),
    })
  );
  process.exit(1);
});
