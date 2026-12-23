import { strict as assert } from "node:assert";
import { test } from "node:test";
import { Client as ModernClient, StreamableHTTPClientTransport as ModernTransport } from "@modelcontextprotocol/client";
import { Client as LegacyClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as LegacyTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "./app.ts";
import type { StaqApi } from "./api.ts";
import type { Chain } from "./chain.ts";
import { Staq } from "./staq.ts";

const URL_OF_MCP = new URL("http://staq.test/mcp");
const TOOLS = ["staq_claim", "staq_now", "staq_plan", "staq_report_trade", "staq_setup", "staq_status", "staq_stop", "staq_submit"];

function served(rateLimitPerIpPerMinute = 1_000) {
  const callers: (string | undefined)[] = [];
  const app = createApp({
    staqFor: (ip) => {
      callers.push(ip);
      return new Staq({} as Chain, {} as StaqApi);
    },
    rateLimitPerIpPerMinute,
  });
  const fetchFromApp = async (input: string | URL | Request, init?: RequestInit) => app.request(new Request(input, init));
  return { app, callers, fetch: fetchFromApp as typeof fetch };
}

async function checkClient(client: ModernClient | LegacyClient) {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), TOOLS);
  assert.match(client.getInstructions() ?? "", /private key/);
  const plan = await client.callTool({ name: "staq_plan", arguments: { percent: 10, budgetUsd: 50 } });
  const [text] = plan.content as { type: string; text: string }[];
  assert.match(text!.text, /save 10% of every buy, sell and send/);
  assert.match(text!.text, /NEXT: ask the user/);
  assert.match(text!.text, /"tool":"staq_setup"/);
  const broken = await client.callTool({ name: "staq_status", arguments: { wallet: `0x${"1".repeat(40)}` } });
  assert.equal(broken.isError, true);
  assert.match((broken.content as { text: string }[])[0]!.text, /No money moved/);
  await client.close();
}

test("a client on the current protocol lists and calls every tool", async () => {
  const client = new ModernClient({ name: "modern", version: "1.0.0" });
  await client.connect(new ModernTransport(URL_OF_MCP, { fetch: served().fetch }));
  await checkClient(client);
});

test("a client on the older protocol lists and calls every tool", async () => {
  const client = new LegacyClient({ name: "legacy", version: "1.0.0" });
  await client.connect(new LegacyTransport(URL_OF_MCP, { fetch: served().fetch }) as never);
  await checkClient(client);
});

test("every protocol version in use can connect without a session", async () => {
  for (const protocolVersion of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]) {
    const response = await initialize(served().app, protocolVersion);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("mcp-session-id"), null);
    assert.match(await response.text(), new RegExp(protocolVersion));
  }
});

test("clients looking for a login find none", async () => {
  const { app } = served();
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server"]) {
    assert.equal((await app.request(path)).status, 404);
  }
});

test("the caller's address reaches the API, and one address has a ceiling", async () => {
  const { app, callers } = served(2);
  assert.equal((await initialize(app)).status, 200);
  assert.equal(callers[0], "1.2.3.4");
  assert.equal((await initialize(app)).status, 200);
  assert.equal((await initialize(app)).status, 429);
});

function initialize(app: ReturnType<typeof createApp>, protocolVersion = "2025-11-25") {
  return app.request("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "cf-connecting-ip": "1.2.3.4",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion, capabilities: {}, clientInfo: { name: "check", version: "1.0.0" } },
    }),
  });
}
