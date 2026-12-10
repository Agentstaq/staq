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
import { BaseAdapter, computeActivationRef } from "@staq/chains";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDb, migrate } from "./db/client.ts";
import { Repos } from "./db/repos.ts";
import { ReadOnlySignerFactory, ReserveService } from "./reserve/service.ts";
import {
  buildSaveTransfer,
  checkSave,
  DEFAULT_YIELD_TRIGGER,
  encodeSave,
  encodeApprove,
  type UsdMicros,
} from "@staq/core";
import { formatSaveClaimMessage } from "./auth/saveMessage.ts";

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
  await db`TRUNCATE rules, nonces, quotes, reserves, reserve_actions, allocations, save_claims`;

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

  // Every send waits for its receipt before the test reads the chain: anvil can
  // answer a send before the block holding it is mined, and a read in between
  // sees the state from before the transaction.
  const userClient = createWalletClient({ account: ACCOUNT, chain: base, transport: http(RPC) });
  const sendAndWait = async (request: { to: Address; data: `0x${string}` }) => {
    const hash = await userClient.sendTransaction(request);
    await adapter.client.waitForTransactionReceipt({ hash });
    return hash;
  };

  // The user's own trade: send $200 of USDC to someone.
  const send200 = () =>
    sendAndWait({
      to: USDC,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "transfer",
        args: ["0x000000000000000000000000000000000000dEaD", parseUnits("200", 6)],
      }),
    });

  const early = await send200();
  const earlyQuote = await call("/v1/quotes", {
    method: "POST",
    body: JSON.stringify({ chainId: 8453, txHash: early, wallet: ACCOUNT.address, intent: "send" }),
  });
  check("before setup, nothing is quoted into the reserve", earlyQuote.body.reason === "not_deployed", earlyQuote.body);

  console.log("\n6. One-time setup, from the user's own wallet");
  const activation = await call(`/v1/wallets/${ACCOUNT.address}/activate`, {
    method: "POST",
    body: JSON.stringify({ token: USDC }),
  });
  const steps = activation.body.steps as { to: string; data: string; value: string }[] | undefined;
  check("activation returns two steps", steps?.length === 2, activation.body);
  check(
    "step 1 is approve(hub, 1), byte for byte",
    steps?.[0]?.data.toLowerCase() === encodeApprove(HUB, 1n).toLowerCase(),
    steps?.[0]
  );
  check(
    "step 2 is allocate(USDC, 1, ref) plus the builder code, byte for byte",
    steps?.[1]?.data.toLowerCase() ===
      encodeSave(USDC, 1n, computeActivationRef(8453, ACCOUNT.address)).toLowerCase(),
    steps?.[1]
  );
  for (const step of steps ?? []) {
    await sendAndWait({ to: step.to as Address, data: step.data as `0x${string}` });
  }
  const code = (await rpc("eth_getCode", [reserve, "latest"])) as { result: string };
  check("the reserve now has code", code.result.length > 2);
  const owner = await adapter.client.readContract({
    address: reserve as Address,
    abi: [{ type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }],
    functionName: "owner",
  });
  check("owner() is the user's wallet", owner === ACCOUNT.address, owner);

  console.log("\n7. A trade, saved through the one-call hot path");
  const txHash = await send200();
  const claimant = "a".repeat(32);
  const signSave = async (who: string) => {
    const message = formatSaveClaimMessage({
      wallet: ACCOUNT.address,
      sourceTxHash: txHash,
      claimant: who,
      issuedAt: new Date(),
    });
    return { message, signature: await ACCOUNT.signMessage({ message }) };
  };

  const saveRes = await call(`/v1/wallets/${ACCOUNT.address}/saves`, {
    method: "POST",
    body: JSON.stringify(await signSave(claimant)),
  });
  console.log("   save:", JSON.stringify(saveRes.body));
  check("the save call allocates and claims", saveRes.body.decision === "allocate" && saveRes.body.claimed === true, saveRes.body);
  check("10% of a $200 send is $20", saveRes.body.allocUsdMicros === "20000000", saveRes.body.allocUsdMicros);
  check("destination is the user's own reserve", saveRes.body.to === reserve, saveRes.body.to);

  const rival = await call(`/v1/wallets/${ACCOUNT.address}/saves`, {
    method: "POST",
    body: JSON.stringify(await signSave("b".repeat(32))),
  });
  check("a second run on the same trade is told to stop", rival.status === 409 && rival.body.error === "save_claimed", rival);

  const retry = await call(`/v1/wallets/${ACCOUNT.address}/saves`, {
    method: "POST",
    body: JSON.stringify(await signSave(claimant)),
  });
  check("the holder retrying is still the holder", retry.body.claimed === true, retry.body);

  const forged = await signSave(claimant);
  const forgedRes = await call(`/v1/wallets/${ACCOUNT.address}/saves`, {
    method: "POST",
    body: JSON.stringify({ ...forged, message: forged.message.replace("Claimant: a", "Claimant: c") }),
  });
  check("a tampered claim is refused", forgedRes.status === 401, forgedRes.body);

  const accepted = checkSave({
    quote: {
      decision: String(saveRes.body.decision),
      ref: String(saveRes.body.ref),
      token: String(saveRes.body.token),
      amount: String(saveRes.body.amount),
      to: String(saveRes.body.to),
      txType: String(saveRes.body.txType),
      allocUsdMicros: String(saveRes.body.allocUsdMicros),
      ruleVersion: String(saveRes.body.ruleVersion),
    },
    derived: { wallet: ACCOUNT.address, chainId: 8453, hub: HUB, reserve, onChainOwner: owner },
    authorized: {
      rule: { mode: "percent", enabled: true, rateBps: 1_000n, types: ["buy", "sell", "send"] },
      version: 1,
      wallet: ACCOUNT.address,
      chainId: 8453,
    },
    pinnedFundingToken: USDC,
    pinnedFundingDecimals: 6,
    evidence: { kind: "stable_leg", usdMicros: 200_000_000n as UsdMicros },
    executedType: "send",
    execution: undefined,
    chainId: 8453,
  });
  check("the gate accepts the real response", accepted.kind === "accept", accepted);
  if (accepted.kind === "accept") {
    const request = buildSaveTransfer(accepted, 6);
    check("the transfer asks Bankr for \"20\", not \"20000000\"", "amount" in request && request.amount === "20", request);
  }

  const before = await adapter.balances(reserve as Address);
  const saveTx = await sendAndWait({
    to: USDC,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [reserve as Address, parseUnits("20", 6)] }),
  });
  const after = await adapter.balances(reserve as Address);
  check(
    "the reserve received exactly 20 USDC",
    (after.get(USDC) ?? 0n) - (before.get(USDC) ?? 0n) === parseUnits("20", 6),
    [before.get(USDC), after.get(USDC)]
  );

  const confirm = await call(`/v1/wallets/${ACCOUNT.address}/saves/confirm`, {
    method: "POST",
    body: JSON.stringify({ sourceTxHash: txHash, saveTxHash: saveTx }),
  });
  check("the save's own transfer is verified and counted", confirm.body.saved === true, confirm.body);

  const wrongSave = await call(`/v1/wallets/${ACCOUNT.address}/saves/confirm`, {
    method: "POST",
    body: JSON.stringify({ sourceTxHash: txHash, saveTxHash: txHash }),
  });
  check("a transaction that is not the save does not count", wrongSave.status === 409, wrongSave.body);

  const summary = await call(`/v1/wallets/${ACCOUNT.address}/summary`);
  check("lifetime saved is the verified 20 USDC", summary.body.lifetimeSavedUsdMicros === "20000000", summary.body.lifetimeSavedUsdMicros);
  check("and the allocated-but-unsent figure is gone", !("lifetimeAllocatedUsdMicros" in summary.body));

  console.log("\n8. Guards");
  const saveQuote = await call("/v1/quotes", {
    method: "POST",
    body: JSON.stringify({ chainId: 8453, txHash: saveTx, wallet: ACCOUNT.address }),
  });
  check("a save is not itself a qualifying trade", saveQuote.body.reason === "staq_tx", saveQuote.body);

  const stranger = await call("/v1/quotes", {
    method: "POST",
    body: JSON.stringify({ chainId: 8453, txHash, wallet: "0x000000000000000000000000000000000000bEEF" }),
  });
  check("another wallet cannot read this trade's cached quote", stranger.body.reason === "not_wallet_tx", stranger.body);

  const wrongChain = await call("/v1/quotes", {
    method: "POST",
    body: JSON.stringify({ chainId: 1, txHash: early, wallet: ACCOUNT.address }),
  });
  const afterWrongChain = await call("/v1/quotes", {
    method: "POST",
    body: JSON.stringify({ chainId: 8453, txHash: early, wallet: ACCOUNT.address }),
  });
  check("a wrong-chain request is refused", wrongChain.body.reason === "unsupported_chain", wrongChain.body);
  check("and leaves the real quote untouched", afterWrongChain.body.reason === "not_deployed", afterWrongChain.body);

  console.log("\n9. Health");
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
