import { strict as assert } from "node:assert";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  erc20Abi,
  http,
  keccak256,
  parseAbi,
  toHex,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { USDC, VAULT } from "./pins.ts";
import type { NextStep, Reply } from "./reply.ts";

const RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8545";
const MCP = process.env.MCP_URL ?? "http://127.0.0.1:3300/mcp";
const API = process.env.STAQ_API_URL ?? "http://127.0.0.1:3200";
const USDC_BALANCE_SLOT = 9n;
const STRANGER: Address = "0x000000000000000000000000000000000000bEEF";
const WETH: Address = "0x4200000000000000000000000000000000000006";
const ROUTER: Address = "0x2626664c2603336E57B271c5C0b26F421741e481";
const MAX_STEPS = 8;

const chain = createPublicClient({ chain: base, transport: http(RPC) });
const anvil = (method: string, params: unknown[]) => chain.request({ method, params } as never);

const mcp = new Client({ name: "fork-test", version: "1.0.0" });
await mcp.connect(new StreamableHTTPClientTransport(new URL(MCP)));

async function call(tool: string, args: Record<string, unknown>): Promise<Reply> {
  const result = await mcp.callTool({ name: tool, arguments: args });
  return result.structuredContent as unknown as Reply;
}

class ObedientAgent {
  readonly account = privateKeyToAccount(generatePrivateKey());
  readonly canSign: boolean;
  gasUsed = 0n;
  approvals = 0;
  private readonly wallet = createWalletClient({ account: this.account, chain: base, transport: http(RPC) });

  constructor(canSign: boolean) {
    this.canSign = canSign;
  }

  get address(): Address {
    return this.account.address;
  }

  async fund(usdc: bigint, eth: bigint): Promise<void> {
    await anvil("anvil_setBalance", [this.address, toHex(eth)]);
    const slot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [this.address, USDC_BALANCE_SLOT]));
    await anvil("anvil_setStorageAt", [USDC, slot, toHex(usdc, { size: 32 })]);
  }

  async send(to: Address, data: Hex, gas: Hex): Promise<Hash> {
    const hash = await this.wallet.sendTransaction({ to, data, gas: BigInt(gas) });
    const receipt = await chain.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success", `reverted: ${to} ${data.slice(0, 10)}`);
    this.gasUsed += receipt.gasUsed;
    return hash;
  }

  async pay(to: Address, amount: bigint): Promise<Hash> {
    return this.wallet.writeContract({ address: USDC, abi: erc20Abi, functionName: "transfer", args: [to, amount] });
  }

  async buyWeth(amount: bigint): Promise<Hash> {
    await this.wallet.writeContract({ address: USDC, abi: erc20Abi, functionName: "approve", args: [ROUTER, amount] });
    const hash = await this.wallet.writeContract({
      address: ROUTER,
      abi: parseAbi([
        "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)",
      ]),
      functionName: "exactInputSingle",
      args: [
        { tokenIn: USDC, tokenOut: WETH, fee: 500, recipient: this.address, amountIn: amount, amountOutMinimum: 1n, sqrtPriceLimitX96: 0n },
      ],
    });
    assert.equal((await chain.waitForTransactionReceipt({ hash })).status, "success");
    return hash;
  }

  async follow(tool: string, args: Record<string, unknown>): Promise<Reply> {
    let reply = await call(tool, args);
    for (let step = 0; step < MAX_STEPS; step += 1) {
      const next: NextStep = reply.next;
      if (next.do === "done") return reply;
      if (next.then === undefined) return reply;
      const filled = { ...next.then.arguments };
      if (next.do === "send_transactions") {
        const hashes: Hash[] = [];
        for (const each of next.calls) hashes.push(await this.send(each.to, each.data, each.gas));
        this.approvals += 1;
        filled[next.then.fillIn ?? ""] = hashes;
      }
      if (next.do === "sign_message") {
        assert.ok(this.canSign, "asked a wallet that cannot sign to sign");
        filled.signature = await this.account.signMessage({ message: next.message });
        this.approvals += 1;
      }
      reply = await call(next.then.tool, filled);
    }
    throw new Error("never finished");
  }
}

const balance = (token: Address, holder: Address) =>
  chain.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [holder] });

async function check(name: string, work: () => Promise<void>): Promise<void> {
  await work();
  console.log(`ok   ${name}`);
}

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
