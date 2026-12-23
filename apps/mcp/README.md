# STAQ MCP

STAQ as tools for any AI agent. One address, no login, no keys:

```
https://mcp.agentstaq.xyz/mcp
```

**Not deployed yet.** The address above works once the steps under
[Deploying](#deploying) are done.

**ChatGPT and Codex are view only,** because OpenAI's
[developer terms](https://openai.com/policies/developer-apps-terms/) don't allow
connectors that help move crypto. They can look up savings and stocks. Every
other AI gets everything.

Outside ChatGPT, the agent also needs a wallet connected that can send transactions on Base. STAQ
returns transactions and messages; the user's own wallet sends or signs them.

## Connecting an agent

Menu names change, so look for "custom connector" or "MCP server" if one has
moved. Choose no authentication wherever it asks.

| Agent | How |
|---|---|
| **Grok Bot** | Open **Connect apps**, then **Add a custom connector** at the bottom. Name `STAQ`, type **Remote HTTPS**, paste the address, then **Add plugin**. Or tell it: "Add the MCP server at https://mcp.agentstaq.xyz/mcp as a custom connector called STAQ." |
| **Grok (grok.com)** | grok.com/connectors, **New Connector**, **Custom**, paste the address. Custom connectors may need a paid plan, and on a business plan an admin may have to add it |
| **xAI API** | Add a tool with `"type": "mcp"`, `"server_label": "staq"` and `"server_url"` set to the address |
| **Claude** | Settings, **Connectors**, **Add custom connector**, paste the address |
| **Claude Code** | `claude mcp add --transport http staq https://mcp.agentstaq.xyz/mcp` |
| **ChatGPT** (view only) | Turn on developer mode in the connector settings, then create a connector with `https://mcp.agentstaq.xyz/chatgpt/mcp` |
| **Cursor** | In `.cursor/mcp.json`: `{"mcpServers": {"staq": {"url": "https://mcp.agentstaq.xyz/mcp"}}}` |
| **Codex** (view only) | In `~/.codex/config.toml`: `[mcp_servers.staq]` then `url = "https://mcp.agentstaq.xyz/chatgpt/mcp"` |
| **Your own agent** | `https://mcp.agentstaq.xyz/agent/mcp`. It may act on a standing instruction from you, such as "buy $20 of ETH every Monday" |
| **Anything else** | Streamable HTTP, protocol 2024-11-05 or later, no session and no sign-in |

Grok Bot sources: [xAI connectors](https://docs.x.ai/grok/connectors),
[adding a custom MCP server to Grok Bot](https://www.getautomata.app/blog/how-to-add-custom-mcp-server-to-grok-bot).

**Saving after every trade depends on the agent remembering.** Where an agent
keeps standing instructions or memory, add: "After every buy, sell or send, call
staq_report_trade with the transaction hash before replying." A miss is picked
up by the next `staq_status` within 24 hours, for wallets that can sign.

## Tools

| Tool | What it does |
|---|---|
| `staq_status` | Savings, rule, budget, what is blocking saves, missed trades |
| `staq_plan` | One sentence into a plan to show the user |
| `staq_setup` | Switches saving on, or changes the rule or budget |
| `staq_report_trade` | Saves after a trade, or finds missed ones |
| `staq_swap` | Swaps and saves a slice in one transaction, for a 0.5% fee |
| `staq_stocks` | $DOZEN's price, stocks and fees, and whether it can be traded now |
| `staq_now` | "Staq $100 for me right now" |
| `staq_claim` | Withdraws to the user's own wallet |
| `staq_stop` | Stops all saving |
| `staq_submit` | Hands back a signature or transaction hashes |

Every answer has one `next`: `send_transactions`, `sign_message`, `ask_user`,
`call_tool` or `done`, plus the tool to call afterwards. An agent that follows
`next` needs to know nothing else about STAQ.

| The wallet | How it works |
|---|---|
| Sends several calls at once | One approval for the set, when `canBatch` is true |
| Sends one call at a time | The same calls, in order |
| Can't sign messages | Pass `walletCanSign: false`. The agent remembers the rule, and missed trades can't be found |
| Only signs, never sends | Can't save on the current contracts |
| Refuses contracts it doesn't know | Can't save on the current contracts |

## Running it

```bash
pnpm --filter @staq/mcp start
```

| Variable | Default |
|---|---|
| `PORT` | 3000 |
| `STAQ_API_URL` | `https://api.agentstaq.xyz` |
| `BASE_RPC_PRIMARY`, `BASE_RPC_FALLBACK` | Free public nodes, which refuse requests under load. Use a paid one in production. It must support `eth_simulateV1` |
| `SWAPS` | `on`. `off` removes `staq_swap` and leaves saving alone |
| `RATE_LIMIT_PER_IP_PER_MINUTE` | 600. Hosted agents share addresses, so many users can count as one |
| `CLIENT_IP_HEADER` | `x-real-ip`, which Railway sets. Use `cf-connecting-ip` behind Cloudflare ([why](../../docs/adr/0026-the-callers-address-comes-from-one-header.md)) |

## Testing

```bash
pnpm --filter @staq/mcp test
```

`src/e2e.fork.ts` runs a real wallet through every tool on a fork of Base with
the live contracts. Start anvil, Postgres, the API and this server against the
fork, then:

```bash
FORK_RPC=http://127.0.0.1:8545 MCP_URL=http://127.0.0.1:3300/mcp STAQ_API_URL=http://127.0.0.1:3200 node --experimental-strip-types apps/mcp/src/e2e.fork.ts
```

`src/swaps.fork.ts` does the same for swaps and the ChatGPT view. Use a fork less
than half an hour old: swaps refuse a price feed that has gone stale.

## Deploying

The API runs on Railway, so the MCP does too: follow the
[launch guide](../../docs/launch-guide.md). `railway.json` here is its config.

To run it on your own machine instead, start the `mcp` service in
`infra/selfhost/docker-compose.yml`, set the `BASE_RPC_*` variables, and add
`mcp.agentstaq.xyz` to the tunnel config and to DNS.
