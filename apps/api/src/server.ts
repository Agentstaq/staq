import { serve } from "@hono/node-server";
import { BaseAdapter } from "@staq/chains";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDb, migrate } from "./db/client.ts";
import { Repos } from "./db/repos.ts";
import { ReadOnlySignerFactory, ReserveService } from "./reserve/service.ts";
import { DEFAULT_YIELD_TRIGGER } from "@staq/core";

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
  });

  const pinned = await adapter.verifyPinnedAddresses();
  if (!pinned.ok) {
    console.error("pinned_address_check_failed", pinned.problems);
    if (config.env.NODE_ENV === "production") process.exit(1);
  }

  const repos = new Repos(db);

  // Signing is opt-in. Without Dynamic credentials the service still verifies
  // transactions, quotes saves and reports balances; it simply cannot move
  // anything, which is the right default for a process that does not need to.
  const reserveService = new ReserveService({
    adapter,
    repos,
    signers: new ReadOnlySignerFactory(),
    maxPerTxUsdMicros: config.maxPerTxUsdMicros,
    maxPerDayUsdMicros: config.maxPerDayUsdMicros,
    yieldTrigger: DEFAULT_YIELD_TRIGGER,
  });

  const app = createApp({ config, adapter, repos, reserveService });

  serve({ fetch: app.fetch, port: config.env.PORT });
  console.log(
    JSON.stringify({
      event: "listening",
      port: config.env.PORT,
      custody: config.env.RESERVE_CUSTODY,
      signing: config.canSign,
    })
  );
}

main().catch((error: unknown) => {
  // Name only: the message can carry a connection string.
  console.error("boot_failed", error instanceof Error ? error.name : "unknown");
  process.exit(1);
});
