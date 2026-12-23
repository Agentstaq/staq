import { strict as assert } from "node:assert";
import { test } from "node:test";
import { Client as ModernClient, StreamableHTTPClientTransport as ModernTransport } from "@modelcontextprotocol/client";
import { Client as LegacyClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as LegacyTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "./app.ts";
import type { StaqApi } from "./api.ts";
import type { Chain } from "./chain.ts";
import { PROFILES } from "./profiles.ts";
import { Staq } from "./staq.ts";

const URL_OF_MCP = new URL("http://staq.test/mcp");
const VIEW_TOOLS = ["staq_status", "staq_stocks"];
const TOOLS = [
  "staq_claim",
  "staq_now",
  "staq_plan",
  "staq_report_trade",
  "staq_setup",
  "staq_status",
  "staq_stocks",
  "staq_stop",
  "staq_submit",
  "staq_swap",
];

function served(rateLimitPerIpPerMinute = 1_000, swaps = true) {
  const callers: (string | undefined)[] = [];
  const app = createApp({
    staqFor: (ip) => {
      callers.push(ip);
      return new Staq({} as Chain, {} as StaqApi);
    },
    rateLimitPerIpPerMinute,
    clientIpHeader: "x-real-ip",
    swaps,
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
  assert.equal((await initialize(app, undefined, { "cf-connecting-ip": "9.9.9.9", "x-forwarded-for": "8.8.8.8" })).status, 429);
});

function initialize(app: ReturnType<typeof createApp>, protocolVersion = "2025-11-25", headers: object = {}) {
  return app.request("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-real-ip": "1.2.3.4",
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion, capabilities: {}, clientInfo: { name: "check", version: "1.0.0" } },
    }),
  });
}

interface Listed {
  readonly name: string;
  readonly title?: string;
  readonly annotations?: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean };
  readonly inputSchema: object;
}

async function rpc(app: ReturnType<typeof createApp>, path: string, method: string, params: object, headers: object = {}) {
  const response = await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await response.text();
  return JSON.parse(text.startsWith("{") ? text : text.split("data: ")[1]!) as { result: Record<string, unknown>; error?: unknown };
}

const toolsFor = async (path: string, params: object = {}, headers: object = {}, swaps = true) =>
  ((await rpc(served(1_000, swaps).app, path, "tools/list", params, headers)).result.tools as Listed[]).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
const names = (tools: Listed[]) => tools.map((tool) => tool.name);

test("ChatGPT gets only look-ups, however it arrives", async () => {
  const chatgpt = { "user-agent": "openai-mcp/1.0.0" };
  assert.deepEqual(names(await toolsFor("/chatgpt/mcp")), VIEW_TOOLS);
  for (const path of ["/mcp", "/agent/mcp", "/claude/mcp"]) assert.deepEqual(names(await toolsFor(path, {}, chatgpt)), VIEW_TOOLS);
  assert.deepEqual(names(await toolsFor("/mcp", { _meta: { "openai/userAgent": "ChatGPT/1.2025" } })), VIEW_TOOLS);
  for (const tool of await toolsFor("/chatgpt/mcp")) {
    assert.equal(tool.annotations?.readOnlyHint, true);
    assert.equal(tool.annotations?.destructiveHint, false);
  }
});

test("a client that names itself only when it connects stays view only afterwards", async () => {
  for (const name of ["openai-mcp", "ChatGPT", "codex-mcp-client"]) {
    const legacy = new LegacyClient({ name, version: "1.0.0" });
    await legacy.connect(new LegacyTransport(URL_OF_MCP, { fetch: served().fetch }) as never);
    const modern = new ModernClient({ name, version: "1.0.0" });
    await modern.connect(new ModernTransport(URL_OF_MCP, { fetch: served().fetch }));
    for (const client of [legacy, modern]) {
      assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name).sort(), VIEW_TOOLS);
      await client.close();
    }
  }
});

test("ChatGPT can't call a tool it wasn't given", async () => {
  const call = { name: "staq_plan", arguments: { percent: 10 } };
  const answer = await rpc(served().app, "/mcp", "tools/call", call, { "user-agent": "openai-mcp/1.0.0" });
  assert.ok(answer.error !== undefined || answer.result.isError === true, JSON.stringify(answer));
});

test("every other AI gets every tool, with notes that fit it", async () => {
  const greeting = async (path: string, clientName: string, userAgent = "node") => {
    const params = { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: clientName, version: "1" } };
    return (await rpc(served().app, path, "initialize", params, { "user-agent": userAgent })).result.instructions as string;
  };
  assert.deepEqual(names(await toolsFor("/mcp", {}, { "user-agent": "Claude-User" })), TOOLS);
  assert.deepEqual(names(await toolsFor("/mcp", {}, { "user-agent": "grok-connectors-manager" })), TOOLS);
  assert.match(await greeting("/mcp", "claude-ai"), /different connector\. If none/);
  assert.match(await greeting("/mcp", "x", "grok-connectors-manager"), /approval card/);
  assert.match(await greeting("/agent/mcp", "my-bot"), /standing instruction/);
  assert.doesNotMatch(await greeting("/mcp", "my-bot"), /standing instruction/);
  assert.match(await greeting("/chatgpt/mcp", "x"), /view only/);
});

test("the first 512 characters of every greeting stand on their own", async () => {
  for (const { instructions, viewOnly } of Object.values(PROFILES)) {
    const start = instructions.slice(0, 512);
    assert.match(start, viewOnly ? /cannot swap, save, withdraw/ : /never holds a key/);
  }
});

test("schemas use only the keywords every AI accepts, and every tool is labelled", async () => {
  const accepted = new Set(["type", "description", "enum", "items", "properties", "required", "minItems", "maxItems"]);
  const check = (schema: Record<string, unknown>, where: string) => {
    for (const [keyword, value] of Object.entries(schema)) {
      assert.ok(accepted.has(keyword), `${where} uses ${keyword}`);
      if (keyword === "properties") {
        for (const [name, property] of Object.entries(value as Record<string, Record<string, unknown>>)) {
          assert.equal(typeof property.type, "string", `${where}.${name} has no type`);
          assert.ok(property.description, `${where}.${name} has no description`);
          check(property, `${where}.${name}`);
        }
      }
      if (keyword === "items") check(value as Record<string, unknown>, `${where}[]`);
    }
  };
  for (const tool of await toolsFor("/mcp")) {
    check(tool.inputSchema as Record<string, unknown>, tool.name);
    assert.ok(tool.title);
    assert.equal(typeof tool.annotations?.readOnlyHint, "boolean");
  }
});

test("bad input is still refused although the schema no longer spells out the pattern", async () => {
  const answer = await rpc(served().app, "/mcp", "tools/call", { name: "staq_status", arguments: { wallet: "0x12" } });
  assert.ok(answer.error !== undefined || answer.result.isError === true);
});

test("swaps can be switched off without touching saving", async () => {
  assert.deepEqual(names(await toolsFor("/mcp", {}, {}, false)), TOOLS.filter((name) => name !== "staq_swap"));
});

test("an oversized request is turned away", async () => {
  const response = await served().app.request("/mcp", { method: "POST", body: "x".repeat(70_000) });
  assert.equal(response.status, 413);
});
