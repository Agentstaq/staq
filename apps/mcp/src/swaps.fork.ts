import { strict as assert } from "node:assert";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MCP, ObedientAgent, call, check, mcp } from "./forkAgent.ts";
import type { Reply } from "./reply.ts";

const wallet = "0x000000000000000000000000000000000000bEEF";

await check("a first swap opens the savings account, saves the slice, and is never saved from twice", async () => {
  const agent = new ObedientAgent(true);
  await agent.fund(500_000_000n, 10n ** 16n);
  const reply = await agent.follow("staq_swap", { wallet: agent.address, from: "USDC", to: "ETH", amountUsd: 100, savePercent: 10 });
  assert.match(reply.say, /The swap is done: 0\.\d+ ETH arrived in the wallet\. STAQ's fee was \$0\.50\. Saved \$10\.00\./);
  const again = await call("staq_report_trade", { wallet: agent.address, tradeTxHash: agent.sent.at(-1), percent: 10 });
  assert.match(again.say, /was a STAQ swap, save or withdrawal/);
  console.log(`     gas for the first swap, all ${agent.sent.length} transactions: ${agent.gasUsed}`);
  assert.match((await agent.follow("staq_claim", { wallet: agent.address, amountUsd: 10 })).say, /Withdrew \$10\.00/);
});

await check("swaps follow the user's rule both ways, and catching up finds nothing left to save", async () => {
  const agent = new ObedientAgent(true);
  await agent.fund(500_000_000n, 10n ** 17n);
  await agent.follow("staq_plan", { wallet: agent.address, percent: 10, budgetUsd: 50 });
  const bought = await agent.follow("staq_swap", { wallet: agent.address, from: "USDC", to: "cbBTC", amount: "50" });
  assert.match(bought.say, /cbBTC arrived.*fee was \$0\.25\. Saved \$5\.00/);
  const sold = await agent.follow("staq_swap", { wallet: agent.address, from: "cbBTC", to: "USDC", amount: "all" });
  assert.match(sold.say, /of USDC arrived.*fee was \$0\.2\d\. Saved \$4\.4\d/);
  const ethSold = await agent.follow("staq_swap", { wallet: agent.address, from: "ETH", to: "USDC", amountUsd: 30 });
  assert.match(ethSold.say, /Saved \$2\.9\d/);
  const unsaved = await agent.follow("staq_swap", { wallet: agent.address, from: "USDC", to: "ETH", amountUsd: 40, savePercent: 0 });
  assert.match(unsaved.say, /The swap is done/);
  assert.doesNotMatch(unsaved.say, /Saved/);
  assert.match((await call("staq_report_trade", { wallet: agent.address })).say, /No missed saves/);
});

await check("a swap that breaks a limit is explained and never built", async () => {
  assert.match((await call("staq_swap", { wallet, from: "USDC", to: "ETH", amountUsd: 5_000 })).say, /over the limit/);
  assert.match((await call("staq_swap", { wallet, from: "ETH", to: "cbBTC", amountUsd: 10 })).say, /has to be USDC/);
});

await check("ChatGPT sees savings and stocks, and nothing it could send", async () => {
  const chatgpt = new Client({ name: "openai-mcp", version: "1.0.0" });
  await chatgpt.connect(new StreamableHTTPClientTransport(new URL(MCP)));
  assert.deepEqual((await chatgpt.listTools()).tools.map((tool) => tool.name).sort(), ["staq_status", "staq_stocks"]);
  const status = await chatgpt.callTool({ name: "staq_status", arguments: { wallet } });
  assert.deepEqual((status.structuredContent as unknown as Reply).next, { do: "done" });
  const stocks = await chatgpt.callTool({ name: "staq_stocks", arguments: { wallet } });
  assert.match((stocks.content as { text: string }[])[0]!.text, /index of 12 tokenized US stocks/);
  await chatgpt.close();
});

await mcp.close();
console.log("all checks passed");
