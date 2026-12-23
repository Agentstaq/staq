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
import { USDC } from "./pins.ts";
import type { NextStep, Reply } from "./reply.ts";

export const RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8545";
export const MCP = process.env.MCP_URL ?? "http://127.0.0.1:3300/mcp";
export const API = process.env.STAQ_API_URL ?? "http://127.0.0.1:3200";
const USDC_BALANCE_SLOT = 9n;
export const STRANGER: Address = "0x000000000000000000000000000000000000bEEF";
const WETH: Address = "0x4200000000000000000000000000000000000006";
const ROUTER: Address = "0x2626664c2603336E57B271c5C0b26F421741e481";
const MAX_STEPS = 8;

export const chain = createPublicClient({ chain: base, transport: http(RPC) });
export const anvil = (method: string, params: unknown[]) => chain.request({ method, params } as never);

export const mcp = new Client({ name: "fork-test", version: "1.0.0" });
await mcp.connect(new StreamableHTTPClientTransport(new URL(MCP)));

export async function call(tool: string, args: Record<string, unknown>): Promise<Reply> {
  const result = await mcp.callTool({ name: tool, arguments: args });
  return result.structuredContent as unknown as Reply;
}

export class ObedientAgent {
  readonly account = privateKeyToAccount(generatePrivateKey());
  readonly canSign: boolean;
  gasUsed = 0n;
  approvals = 0;
  readonly sent: Hash[] = [];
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

  async send(to: Address, data: Hex, gas: Hex, value: Hex): Promise<Hash> {
    const hash = await this.wallet.sendTransaction({ to, data, gas: BigInt(gas), value: BigInt(value) });
    this.sent.push(hash);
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
        for (const each of next.calls) hashes.push(await this.send(each.to, each.data, each.gas, each.value));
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

export const balance = (token: Address, holder: Address) =>
  chain.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [holder] });

export async function check(name: string, work: () => Promise<void>): Promise<void> {
  await work();
  console.log(`ok   ${name}`);
}
