/**
 * End-to-end check against a forked Base node.
 *
 * Not a unit test: it needs anvil forking Base, the contracts deployed, and
 * Postgres running. It exists because everything else in this repo is tested
 * against fakes, and fakes agree with whatever you believed when you wrote
 * them. This runs the real signature verification, the real hub, the real
 * Chainlink feeds and the real USDC contract.
 *
 *   anvil --fork-url https://mainnet.base.org --chain-id 8453
 *   forge script script/Deploy.s.sol:Deploy --broadcast ...
 *   node --experimental-strip-types --env-file=.env apps/api/src/e2e.fork.ts
 */
import {
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  http,
  keccak256,
  parseUnits,
  type Address,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { BaseAdapter } from "@staq/chains";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDb, migrate } from "./db/client.ts";
import { Repos } from "./db/repos.ts";
import { ReadOnlySignerFactory, ReserveService } from "./reserve/service.ts";
import { DEFAULT_YIELD_TRIGGER } from "@staq/core";

const RPC = process.env.BASE_RPC_PRIMARY!;
const HUB = process.env.STAQ_HUB_ADDRESS! as Address;

// anvil account #2, funded on the fork.
const ACCOUNT = privateKeyToAccount(
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"
);
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
/**
 * USDC's `balances` mapping slot on Base, used to fund the test wallet.
 *
 * Writing the slot directly rather than impersonating a whale: whale balances
 * change with every fork block, so a test that depends on one is a test that
 * breaks on a Tuesday for reasons that have nothing to do with our code.
 */
const USDC_BALANCE_SLOT = 9;

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, detail?: unknown) {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}`, detail ?? "");
  }
}

async function rpc(method: string, params: unknown[]) {
  const response = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return response.json();
}

async function main() {
  const config = loadConfig();
  const db = createDb(config.env.DATABASE_URL);
  await migrate(db);

  // Start from a clean slate so a rerun is meaningful.
  await db`TRUNCATE rules, nonces, quotes, reserves, reserve_actions, allocations`;

  const repos = new Repos(db);
  const adapter = new BaseAdapter({ rpcUrls: config.rpcUrls, staqAddresses: [HUB], hubAddress: HUB });

  const app = createApp({
    config,
    adapter,
    repos,
    reserveService: new ReserveService({
      adapter,
      repos,
      signers: new ReadOnlySignerFactory(),
      maxPerTxUsdMicros: config.maxPerTxUsdMicros,
      maxPerDayUsdMicros: config.maxPerDayUsdMicros,
    minGasBufferWei: config.minGasBufferWei,
      yieldTrigger: DEFAULT_YIELD_TRIGGER,
    }),
  });

  const call = async (path: string, init?: RequestInit) => {
    const response = await app.fetch(
      new Request(`http://local${path}`, {
        ...init,
        headers: { "content-type": "application/json", "cf-connecting-ip": "1.2.3.4" },
      })
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  console.log("\n1. Pinned addresses verified against the fork");
  const pinned = await adapter.verifyPinnedAddresses();
  check("every pinned token and feed matches on-chain", pinned.ok, pinned.problems);

  console.log("\n2. Reserve derivation");
  const reserve = await adapter.reserveOf(ACCOUNT.address);
  check("hub returns a reserve address", /^0x[0-9a-fA-F]{40}$/.test(reserve), reserve);
  const again = await adapter.reserveOf(ACCOUNT.address);
  check("derivation is stable", reserve === again);

  console.log("\n3. Enable STAQ with a real signature");
  const nonceRes = await call("/v1/auth/nonce", {
    method: "POST",
    body: JSON.stringify({ wallet: ACCOUNT.address }),
  });
  check("nonce issued", nonceRes.status === 200 && typeof nonceRes.body.nonce === "string");

  const message = [
    "STAQ rule update v1",
    `Wallet: ${ACCOUNT.address}`,
    "Chain: 8453",
    "Enabled: true",
    "Mode: percent",
    "Rate: 1000 bps",
    "Types: buy,sell,send",
    `Nonce: ${nonceRes.body.nonce}`,
    `Issued: ${new Date().toISOString()}`,
  ].join("\n");

  const signature = await ACCOUNT.signMessage({ message });
  const ruleRes = await call(`/v1/wallets/${ACCOUNT.address}/rule`, {
    method: "PUT",
    body: JSON.stringify({ message, signature }),
  });
  check("rule accepted with a valid signature", ruleRes.status === 200, ruleRes.body);
  check("reserve registered on enable", ruleRes.body.reserve === reserve, ruleRes.body.reserve);

  console.log("\n4. Signature rejection");
  const nonce2 = await call("/v1/auth/nonce", {
    method: "POST",
    body: JSON.stringify({ wallet: ACCOUNT.address }),
  });
  const tampered = message
    .replace("Rate: 1000 bps", "Rate: 5000 bps")
    .replace(/Nonce: .*/, `Nonce: ${nonce2.body.nonce}`);
  const tamperedRes = await call(`/v1/wallets/${ACCOUNT.address}/rule`, {
    method: "PUT",
    body: JSON.stringify({ message: tampered, signature }),
  });
  check("a tampered rate is refused", tamperedRes.status === 401, tamperedRes.body);

  const replayRes = await call(`/v1/wallets/${ACCOUNT.address}/rule`, {
    method: "PUT",
    body: JSON.stringify({ message, signature }),
  });
  check("the same nonce cannot be reused", replayRes.status === 401, replayRes.body);

  console.log("\n5. A real transaction, quoted");
  // Fund the wallet with real USDC by writing its balance slot on the fork.
  const slot = keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "uint256" }],
      [ACCOUNT.address, BigInt(USDC_BALANCE_SLOT)]
    )
  );
  await rpc("anvil_setStorageAt", [
    USDC,
    slot,
    `0x${parseUnits("500", 6).toString(16).padStart(64, "0")}`,
  ]);

  const balance = await adapter.balances(ACCOUNT.address);
  check("test wallet funded with USDC", (balance.get(USDC) ?? 0n) >= parseUnits("500", 6), balance.get(USDC));

  // The user's own trade: send $200 of USDC to someone.
  const userClient = createWalletClient({ account: ACCOUNT, chain: base, transport: http(RPC) });
  const txHash = await userClient.sendTransaction({
    to: USDC,
    data: encodeFunctionData({
      abi: erc20Abi,
      functionName: "transfer",
      args: ["0x000000000000000000000000000000000000dEaD", parseUnits("200", 6)],
    }),
  });

  const quoteRes = await call("/v1/quotes", {
    method: "POST",
    body: JSON.stringify({ chainId: 8453, txHash, wallet: ACCOUNT.address, intent: "send" }),
  });

  console.log("   quote:", JSON.stringify(quoteRes.body));
  check("quote allocates", quoteRes.body.decision === "allocate", quoteRes.body);
  check("10% of a $200 send is $20", quoteRes.body.allocUsdMicros === "20000000", quoteRes.body.allocUsdMicros);
  check("funded in USDC", (quoteRes.body.token as string)?.toLowerCase() === USDC.toLowerCase());
  check("20 USDC in base units", quoteRes.body.amount === "20000000", quoteRes.body.amount);
  check("destination is the user's own reserve", quoteRes.body.to === reserve, quoteRes.body.to);

  console.log("\n6. Idempotency");
  const repeat = await call("/v1/quotes", {
    method: "POST",
    body: JSON.stringify({ chainId: 8453, txHash, wallet: ACCOUNT.address, intent: "send" }),
  });
  check("the same transaction returns the same ref", repeat.body.ref === quoteRes.body.ref);
  check("and the same amount", repeat.body.amount === quoteRes.body.amount);

  console.log("\n7. Recursion guard");
  // A transfer into the reserve is STAQ's own move and must never itself save.
  const saveTx = await userClient.sendTransaction({
    to: USDC,
    data: encodeFunctionData({
      abi: erc20Abi,
      functionName: "transfer",
      args: [reserve as Address, parseUnits("20", 6)],
    }),
  });
  const saveQuote = await call("/v1/quotes", {
    method: "POST",
    body: JSON.stringify({ chainId: 8453, txHash: saveTx, wallet: ACCOUNT.address }),
  });
  check("a save is not itself a qualifying trade", saveQuote.body.decision === "skip", saveQuote.body);
  check("skipped as a STAQ transaction", saveQuote.body.reason === "staq_tx", saveQuote.body.reason);

  console.log("\n8. Health");
  const health = await call("/v1/health");
  check("health is ok", health.body.status === "ok", health.body);

  console.log(`\n${passed} passed, ${failed} failed\n`);
  await db.end();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error("e2e failed:", error);
  process.exit(1);
});
