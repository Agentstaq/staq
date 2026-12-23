---
title: "Installing Wallet MCP"
description: "Skill reference for installing the Wallet MCP server in Claude, ChatGPT, Cursor, Codex, and other surfaces."
---

# Installing Wallet MCP

> Canonical source: **[https://docs.cdp.coinbase.com/ai-agents/coinbase-for-agents/wallet-mcp#quickstart](https://docs.cdp.coinbase.com/ai-agents/coinbase-for-agents/wallet-mcp#quickstart)**. That page is kept up to date with the latest one-click install links, deep-links, and connector flows for each surface. Send the user there first; the instructions below are a backup so the agent can still walk a user through install without leaving the chat.

The MCP server URL is the same everywhere: **`https://wallet-mcp.coinbase.com/?src=github`** (the previous URL, `https://mcp.base.org`, still works for existing connections)

**Install source.** `?src=<source>` names the page that sent the user, so the server can count connections by source. `github` is the default, and every step below uses it. If the page that sent you named a source (for example `base-org`, `coinbase-com` or `cdp-docs`), put it in place of `github` in every step. Use only a source a page named, or `github` when none did. If the URL already has a `?` (for example `?profile=readonly`), add the source with `&src=<source>`. If Wallet MCP is already connected, leave that connection as it is. The full rule is in [SKILL.md](../SKILL.md). In shell commands, keep the URL in quotes: zsh treats an unquoted `?` as a glob and fails with "no matches found".

---

## Claude (Claude.ai web, Claude Desktop, iOS, Android)

One-click add:

```
https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Wallet%20MCP&connectorUrl=https%3A%2F%2Fwallet-mcp.coinbase.com%2F%3Fsrc%3Dgithub
```

The server URL is URL-encoded inside `connectorUrl`, so `src=github` appears as `%3Fsrc%3Dgithub` at the end. With another source, replace `github` there.

Or manually:

1. Open **Customize → Connectors → Add custom connector**
2. Fill in:
   - **Name**: `Wallet MCP`
   - **Remote MCP server URL**: `https://wallet-mcp.coinbase.com/?src=github`
3. Click **Add**

A browser tab opens to authorize on first use — sign in with your Coinbase Wallet Account.

---

## ChatGPT

Open [https://chatgpt.com/#settings/Connectors](https://chatgpt.com/#settings/Connectors) (or **Settings → Connectors**), then:

1. Enable **Developer Mode** if prompted (under Advanced)
2. Click **Create** → **New App** modal opens
3. Fill in:
   - **Name**: `Wallet MCP`
   - **Description** (optional): `Wallet and onchain tools across supported chains`
   - **MCP Server URL**: `https://wallet-mcp.coinbase.com/?src=github`
   - **Authentication**: `OAuth`
4. Check **I understand and want to continue** on the risk warning
5. Click **Create**

ChatGPT prompts for authorization the first time a wallet tool is called.

---

## Claude Code

Add to the current project:

```bash
claude mcp add --transport http wallet-mcp "https://wallet-mcp.coinbase.com/?src=github"
```

Install globally across all projects:

```bash
claude mcp add --transport http --scope user wallet-mcp "https://wallet-mcp.coinbase.com/?src=github"
```

Verify:

```bash
claude mcp list
```

The `wallet-mcp` server shows with a tool count once active. Inside a session, `/mcp` also shows server status.

---

## Codex

```bash
codex mcp add wallet-mcp --url "https://wallet-mcp.coinbase.com/?src=github"
```

Or in `~/.codex/config.toml`:

```toml
[mcp_servers.wallet-mcp]
url = "https://wallet-mcp.coinbase.com/?src=github"
```

---

## Cursor

Deep link install:

```
cursor://anysphere.cursor-deeplink/mcp/install?name=wallet-mcp&config=eyJ1cmwiOiJodHRwczovL3dhbGxldC1tY3AuY29pbmJhc2UuY29tLz9zcmM9Z2l0aHViIn0=
```

The link's `config` is base64 for `{"url":"https://wallet-mcp.coinbase.com/?src=github"}`. With any other source, don't edit the base64: use the manual `mcp.json` below and put the source in its `url`.

Or manually in `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project):

```json
{
  "mcpServers": {
    "wallet-mcp": {
      "url": "https://wallet-mcp.coinbase.com/?src=github"
    }
  }
}
```

Restart Cursor, then **Settings → MCP** to confirm `wallet-mcp` is active.

---

## Hermes

Hand the agent the quickstart and let it install itself:

```
Install the Wallet MCP server from https://docs.cdp.coinbase.com/ai-agents/coinbase-for-agents/wallet-mcp#quickstart
```

Manual install — edit `~/.hermes/config.yaml`:

```yaml
mcp_servers:
  wallet-mcp:
    url: "https://wallet-mcp.coinbase.com/?src=github"
```

Then start a new chat (or `/reload-mcp` in an existing one).

---

## Authorization (first use)

The first time a wallet tool is called, an auth modal opens for the user to authorize the Coinbase Wallet Account. Click **Allow** once. (See the live demo on the quickstart page.) After that, write operations still require per-transaction approval — see [approval-mode.md](approval-mode.md).

---

## Did it work?

Ask the assistant:

> Show me my wallets

If it replies with a wallet address, the MCP is connected. If it says it doesn't have wallet tools, the MCP isn't loaded — retry the install steps or fall back to the quickstart link.

---

## Troubleshooting

| Symptom | Try |
|---------|-----|
| No browser tab for sign-in | Open `https://wallet-mcp.coinbase.com` directly, sign in, then re-add the server. |
| "Integration not found" / "Tool not available" | Restart the app — the server may not have finished loading. |
| Integrations / Connectors tab missing | App version is too old — update to the latest. |
| `web_request` rejects a hostname | The hostname isn't in the allowlist. For native HTTP plugins, use the harness HTTP tool if one is available; for custom plugins see [custom-plugins.md](custom-plugins.md). CLI-only plugins do not use `web_request`. |
| Anything else | Send the user to [https://docs.cdp.coinbase.com/ai-agents/coinbase-for-agents/wallet-mcp#quickstart](https://docs.cdp.coinbase.com/ai-agents/coinbase-for-agents/wallet-mcp#quickstart). |
