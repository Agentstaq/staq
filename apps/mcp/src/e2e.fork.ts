import { strict as assert } from "node:assert";
import type { Address, Hash } from "viem";
import { API, ObedientAgent, STRANGER, anvil, balance, call, chain, check, mcp } from "./forkAgent.ts";
import { USDC, VAULT } from "./pins.ts";

const signer = new ObedientAgent(true);
const setupTerms = { wallet: signer.address, percent: 10, budgetUsd: 50 };

await check("a wallet with no ETH is warned, and one with no USDC is given nothing to send", async () => {
  await signer.fund(1_000_000_000n, 0n);
  const noGas = await call("staq_setup", { ...setupTerms, userAgreed: true });
  assert.equal(noGas.next.do, "send_transactions");
  assert.match(noGas.say, /no ETH/);
  await signer.fund(0n, 10n ** 16n);
  assert.match((await call("staq_setup", { ...setupTerms, userAgreed: true })).say, /holds \$0\.00 of USDC/);
});

await check("one plan, one yes, and saving is on", async () => {
  await signer.fund(1_000_000_000n, 10n ** 16n);
  const plan = await call("staq_plan", setupTerms);
  assert.equal(plan.next.do, "ask_user");
  const reply = await signer.follow("staq_plan", setupTerms);
  assert.match(reply.say, /Saving is on: save 10% of every buy, sell and send/);
  assert.equal(signer.approvals, 2);
});

let sendTx: Hash;
await check("a $30 send saves $3, puts it to work, and STAQ's history counts it", async () => {
  sendTx = await signer.pay(STRANGER, 30_000_000n);
  const before = signer.gasUsed;
  const reply = await signer.follow("staq_report_trade", { wallet: signer.address, tradeTxHash: sendTx });
  assert.match(reply.say, /Saved \$3\.00\./);
  assert.match(reply.say, /earning interest/);
  assert.equal(reply.details?.note, undefined);
  console.log(`     gas for save and earn: ${signer.gasUsed - before}`);
  const summary = await fetch(`${API}/v1/wallets/${signer.address}/summary`).then((r) => r.json() as Promise<Record<string, unknown>>);
  assert.equal(summary.lifetimeSavedUsdMicros, "3000000");
});

await check("reporting the same trade again saves nothing", async () => {
  const reply = await call("staq_report_trade", { wallet: signer.address, tradeTxHash: sendTx });
  assert.match(reply.say, /already been saved/);
});

await check("a $40 swap into ETH saves $4", async () => {
  const swap = await signer.buyWeth(40_000_000n);
  assert.match((await signer.follow("staq_report_trade", { wallet: signer.address, tradeTxHash: swap })).say, /Saved \$4\.00\./);
});

await check("Staq $5 now saves exactly $5", async () => {
  assert.match((await signer.follow("staq_now", { wallet: signer.address, amountUsd: 5 })).say, /Saved \$5\.00\..*Savings now: \$1[12]\./);
});

await check("trades nobody reported are found and saved", async () => {
  await signer.pay(STRANGER, 10_000_000n);
  await signer.pay(STRANGER, 20_000_000n);
  const reply = await signer.follow("staq_report_trade", { wallet: signer.address });
  assert.match(reply.say, /Saved \$3\.00\./);
  assert.match((await call("staq_report_trade", { wallet: signer.address })).say, /No missed saves/);
});

await check("a dollar amount comes back out to the wallet, part of it from the vault", async () => {
  const before = await balance(USDC, signer.address);
  assert.match((await signer.follow("staq_claim", { wallet: signer.address, amountUsd: 6.5 })).say, /Withdrew \$6\.50/);
  assert.equal((await balance(USDC, signer.address)) - before, 6_500_000n);
});

await check("everything comes out, including after a gain, and the vault is empty", async () => {
  await anvil("evm_increaseTime", [90 * 24 * 3600]);
  await anvil("evm_mine", []);
  const quoted = await call("staq_claim", { wallet: signer.address, everything: true });
  assert.match(quoted.say, /STAQ's 10% of the interest/);
  const reply = await signer.follow("staq_claim", { wallet: signer.address, everything: true });
  assert.match(reply.say, /Savings now: \$0\.00/);
  const status = await call("staq_status", { wallet: signer.address });
  assert.equal(await balance(VAULT, status.details?.savingsAccount as Address), 0n);
});

await check("stop sets the budget to zero, pauses the rule, and later trades save nothing", async () => {
  assert.match((await signer.follow("staq_stop", { wallet: signer.address })).say, /paused/);
  const trade = await signer.pay(STRANGER, 10_000_000n);
  assert.match((await call("staq_report_trade", { wallet: signer.address, tradeTxHash: trade })).say, /paused/);
});

await check("a wallet that cannot sign saves with the rule its agent remembers", async () => {
  const agent = new ObedientAgent(false);
  await agent.fund(500_000_000n, 10n ** 16n);
  const on = await agent.follow("staq_plan", { wallet: agent.address, percent: 5, budgetUsd: 2, walletCanSign: false });
  const rule = on.details?.remember as Record<string, unknown>;
  const first = await agent.pay(STRANGER, 20_000_000n);
  assert.match((await agent.follow("staq_report_trade", { wallet: agent.address, tradeTxHash: first, ...rule })).say, /Saved \$1\.00\./);
  const second = await agent.pay(STRANGER, 40_000_000n);
  const spent = await call("staq_report_trade", { wallet: agent.address, tradeTxHash: second, ...rule });
  assert.equal(spent.next.do, "ask_user");
  assert.match(spent.say, /only \$0\.99/);
  assert.match((await agent.follow("staq_stop", { wallet: agent.address, walletCanSign: false })).say, /stopped/);
  assert.match((await agent.follow("staq_claim", { wallet: agent.address, everything: true })).say, /Withdrew \$1\.00/);
});

await mcp.close();
console.log("all checks passed");
