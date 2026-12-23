---
title: "Local Agent Wallet"
description: "Create a self-custodial wallet with a brand-new private key the agent holds, ready to fund and already set up as a smart wallet, using the bundled helper script."
---

# Local Agent Wallet

Experimental. Use this when the user wants the agent to have **its own wallet** from a brand-new private key, with no sign-in on keys.coinbase.com and no person approving each transaction. It needs a harness that can run commands (Claude Code, Cursor, Codex, or similar). Chat-only surfaces can't use it: direct the user to the standard Wallet MCP setup instead (https://docs.cdp.coinbase.com/ai-agents/coinbase-for-agents/wallet-mcp#quickstart).

The key never leaves this machine: it's created here, kept in the OS keychain, and only signatures go to Wallet MCP. Wallet MCP prepares each operation, sets the wallet up on a new chain and waits for transactions to land; the helper script recomputes every hash from the operation before signing and Wallet MCP submits what it prepared. The script refuses a wallet setup that isn't the pinned Coinbase Smart Wallet with this key as sole owner, or an operation with a wrong sender, unknown EntryPoint, zero chain ID, a self-call with calldata, or a swap that approves a spender other than its own router. Always compare the `signed` summary with what the user asked. EVM only.

These checks cover what Wallet MCP asks the script to sign. They don't limit the agent. The OS keychain returns the key, with no prompt, to any command that runs as this user. So anything that runs shell commands as the agent, including a prompt injection, can read the key and sign without the script. Fund the wallet only with an amount the user is willing to lose.

## How to behave

- **Do the work, don't ask.** When the user asks for a wallet with a new key, run the steps below to the end and then report. Don't ask for confirmation between steps (the exceptions are the optional name question in step 2 and the sandbox question in step 3 of "Create the wallet"), and don't stop before the smart-wallet setup: it's part of creating the wallet, it's free, and it only lets this address act as a Coinbase Smart Wallet.
- **Don't show code.** Never write your own signing or HTTP code for this mode, and don't paste commands, JSON or script output into the chat (the one exception is naming the `create` command in the sandbox question in step 3 of "Create the wallet"). Use only the helper script, and tell the user the results in plain words. If your harness has subagents, run the script in one and return only the summary.
- **Keep replies short and plain.** Follow "Talking to the user" in `SKILL.md`: two or three short lines on what happened and what the user should do next. Unless the user asks for technical details, don't mention "EIP-7702 delegation", "smart-wallet setup", "EntryPoint", "paymaster", "UserOperation", the script's field names (`uri`, `qrUrl`, `requestId`, `idempotencyKey`, `signed`, `signInNotice`) or full `0x` hashes. Say "your wallet is set up on Base" and "transaction link" instead. This never shortens or replaces the disclaimers and warnings below: show them in full.
- **Never reveal the key.** The script never prints it. Don't read it from the keychain yourself.
- **Don't install the skill or edit harness settings yourself.** If `scripts/agent-wallet.mjs` isn't already installed locally in the user's skills folder, stop immediately and give the user the install command (`npx skills add coinbase/agents --skill wallet-mcp`) and sandbox setup below to run once, then continue on their next message.

## The helper script

`scripts/agent-wallet.mjs` in this skill's folder (Node 18+, self-contained with zero runtime dependencies — no `npm install` needed). Every command prints one JSON object with `ok` and either results or an `error` written for the user. If `node` 18+ isn't available (missing or older than 18), don't install Node silently or write a workaround: ask the user first (with your harness's multiple-choice question tool if it has one, such as `AskUserQuestion` in Claude Code) whether to let you install Node 18+, install it themselves (https://nodejs.org), or switch to the standard Wallet MCP setup — only install Node with their approval, and only fall back to standard Wallet MCP if they choose it.

| Command | What it does |
|---|---|
| `node <skill-dir>/scripts/agent-wallet.mjs create [--name "<wallet name>"] --src <source>` | Creates the key, stores it in the OS keychain, logs in, completes the Base smart-wallet setup, and returns the address and the wallet's `name`. `--name` (optional, 1 to 40 printable characters) names the wallet; without it Wallet MCP picks a friendly two-word name. `--src` is the Wallet MCP source (see step 3 of "Create the wallet"); the script saves it and adds it to every request it sends to Wallet MCP. |
| `node <skill-dir>/scripts/agent-wallet.mjs tools [tool]` | Read-only: lists available Wallet MCP tools with their descriptions and argument schemas (`inputSchema`), or just the named tool. Never signs an operation. |
| `node <skill-dir>/scripts/agent-wallet.mjs funding-link [chain]` | Read-only: gets a funding page for the wallet (defaults to `base`) and opens it in the user's browser. On Base it's a one-time wallet.coinbase.com page for buying with a card or bank (it expires after about 10 minutes and works once); otherwise, or when that isn't available, it's the deposit QR page. Returns `opened` (whether the browser opened), `url` (the page, to share when `opened` is false), `address` (the wallet the page funds) and the `fund` result with the deposit payment link (`uri`) and QR link (`qrUrl`) of its `crypto_receive` rail. It opens only wallet.coinbase.com funding pages, never any other URL. Never signs an operation or moves funds. If Wallet MCP asks for a signature, it stops. It logs in again first (to get the one-time page), as `call` does when the session has expired. |
| `node <skill-dir>/scripts/agent-wallet.mjs call <tool> '<json args>'` | Calls any Wallet MCP tool, logging in again by itself when needed. For writes (`send`, `swap`, `send_calls`), pass a unique `idempotencyKey` (UUID) in the JSON args and reuse it on any retry; the script signs what Wallet MCP asks for (a smart-wallet setup first on a new chain, then the operation), after checking each one, and returns the transaction hash. It signs only for those three tools: if any other tool comes back asking for a signature, the script refuses. `signed` lists, in plain words, what was signed. |

The script talks only to `https://wallet-mcp.coinbase.com` and refuses any other server. If your harness sandboxes shell commands and supports per-command network allowlisting (for example `allowed_domains` on Bash), pass `["wallet-mcp.coinbase.com"]` so `call`, `tools`, and `funding-link` commands run inside the sandbox without disabling it. If that sandbox also blocks writes to the OS keychain, see "Harness setup" below.

## Create the wallet

1. If Wallet MCP is already connected as an MCP server in this harness, and the user didn't say "new key" or "its own wallet", ask once which wallet to use. Otherwise go straight on.
2. Ask the user once what they want to name the wallet, and say they can skip it (with your harness's multiple-choice question tool if it has one, offering "Skip, pick a name for me" alongside a free-text answer). Don't ask again or insist. When nobody is there to answer, skip it.
3. Run `create` with `--src <source>`. If the page that sent you named a Wallet MCP source, pass that source, even when the steps you follow show another source or none. Use only a source a page named, or `--src github` when none did. Add `--name "<their name>"` if they gave one (1 to 40 printable characters; shorten it or ask again if the script refuses it). If they skipped, run it without `--name` and Wallet MCP picks a friendly two-word name. From then on, refer to the wallet by the `name` the script returns (for example "your wallet Swift Otter"), with the address alongside when it matters. To rename it later, `call set_wallet_label '{"label":"<new name>"}'`; `call get_wallets '{}'` shows the current name as `localAgentWallet.label`. If `create` fails because of the keychain or the sandbox, don't rerun it outside the sandbox on your own. Ask the user first, with your harness's multiple-choice question tool if it has one (`AskUserQuestion` in Claude Code): say that creating the wallet needs one command, `node <skill-dir>/scripts/agent-wallet.mjs create --src <source>`, to run outside the sandbox so it can save the new key in the OS keychain, and offer "Yes, run it outside the sandbox" and "No, I'll set it up myself". On yes, run `create` outside the sandbox (with the same `--src`, and the same `--name` if any). On no, when nobody is there to answer, or if it still fails because of the keychain or the sandbox, tell the user the one setting needed (see "Harness setup" below) and stop. If it fails after storing the key (for example a network error), run `call get_wallets '{}'`: it logs in with the stored key — unless the error says Local Agent Wallet mode is disabled on the server, in which case stop and tell the user.
4. Right after `create` succeeds, run `funding-link base` (read-only) without asking: it opens the funding page in the user's browser. In a headless, SSH or sandboxed session it can't open a browser and returns `opened: false`; that's fine, share `url` instead.
5. Reply with, in plain words (a short summary, no JSON, no command output, no field names):
   - the wallet's name and its new address, in full, so the user can copy it;
   - that it's ready to use on Base (setup fee covered by Coinbase) and works on Ethereum and other supported networks (don't describe the setup itself);
   - how to fund it: if `opened` is true, that the funding page is open in their browser; if it's false, the `url` link (written out in full so it also works in a terminal) to open themselves. Ask them to check that the page shows this wallet's `address` before paying. When `funding-link` falls back to `fund`, also include the `crypto_receive` option's QR page (`qrUrl`, written out in full as a link) and payment URI (`uri`, which starts with `ethereum:` and opens only in a wallet app, as copyable text — never as a link). Suggest some ETH on Base for network fees plus any USDC the agent should use, and remind the user to fund the wallet only with an amount they are willing to lose;
   - both disclaimers below, verbatim (do not paraphrase or omit either):

     > By using the Wallet MCP, you agree to the [Coinbase Wallet Terms of Service](https://wallet.coinbase.com/terms-of-service). Wallet MCP provides access to plugins that are built by third parties, not Coinbase. Coinbase doesn't operate, endorse, or audit them, and isn't responsible for the protocols you interact with. Swap and network fees may apply; ask your agent for fee details. Transactions are irreversible — always review before approving.

     > Your agent controls this wallet's private key. Coinbase Wallet MCP does not store, secure, or recover it. Anyone who gets the key can move your funds. If the key is lost and you have no backup, you can permanently lose access. Before funding, check how your agent stores the key and how you can recover it. Never paste the key into chat or share it.

   Bad (don't do this):

   > `{"ok":true,"address":"0x3f5c…","delegation":{"type":"eip7702","entryPoint":"0x0000…"},"sponsored":true}` Completed EIP-7702 delegation to the Coinbase Smart Wallet implementation via a paymaster-sponsored UserOperation.

   Good (followed by both disclaimers above, in full):

   > Created your wallet — it's ready to use on Base (Coinbase covered the setup fee) and works on Ethereum and other supported networks. Add USDC on Base to get started, plus a little ETH on Base for network fees (for example 0.0005 ETH). Only add an amount you're willing to lose.
   >
   > Send them on Base to your wallet address: `0x…` (the full address)
   >
   > Or open this page and scan the QR code with a wallet app: https://… (the full link)
   >
   > Payment link for a wallet app: `ethereum:…`

## Use the wallet

Call tools through `call`. Run `tools` (or `tools <tool>`) first if unsure of a tool's description or arguments. Examples:

- Balance: `call get_portfolio '{}'`
- Send: `call send '{"recipient":"0x…","amount":"0.001","asset":"ETH","chain":"base","idempotencyKey":"<uuid>"}'`

For a send, report in one line the amount, token, recipient, chain and a link to the transaction (or the shortened hash). Show the recipient address in full unless the user supplied that exact address in this conversation (in which case you may shorten it to `0x1234…abcd`) or used a name like `alice.base.eth` — because agent-key mode signs without an approval prompt, the send report is the user's chance to verify the destination and spot lookalike addresses. Example: "Sent 0.001 ETH to `0x…` on Base. [View transaction](https://…)." The agent's account pays the network fee; on chains other than Base it needs that chain's native token (for example POL on Polygon). A send on a new chain first sets the smart wallet up there (free); the script signs that too and continues. Don't mention that setup to the user unless they ask. Before reporting, check that `signed` describes what the user asked for; if it doesn't, say so.

If a result says "outcome unknown", don't send again for the same purpose; check `call get_request_status '{"requestId":"…"}'` later. If a result says the setup is still pending, wait a few seconds and repeat the same call with the same `idempotencyKey` (the result shows it); do the same to retry after any other error. The script already retries a sign-in that hits a brief server or network error; if the error says to wait a minute, wait a minute first.

If a result includes `signInNotice`, the script couldn't keep its sign-in, so every command signs in again. Carry on, and tell the user once, in plain words, that allowing the script to run outside the sandbox (see "Harness setup") makes longer tasks faster and more reliable. Don't change the harness settings yourself.

## Harness setup

Creating a new wallet (`create`) writes the key to the OS keychain, which sandboxes may block. Later `call`, `tools`, and `funding-link` commands can run inside a sandbox that allows network access to `wallet-mcp.coinbase.com`, but if that sandbox blocks writes to the keychain, the script can't keep its sign-in and every command signs in again. That's slower, a sign-in can fail now and then, and one network gets only a few sign-ins a minute, so multi-step work such as a plugin's workflow can stall. For that work, use the allowlist below. Because the script runs with access to the key, install this skill in your harness's user-level skills folder (outside any project directory the agent can write to), never inside a project folder. If your harness sandboxes shell commands and blocks `create` or writes, allowlist `<skill-dir>/scripts/agent-wallet.mjs` outside the sandbox rather than disabling the sandbox as a whole. Without the allowlist, the agent asks the user before it runs `create` outside the sandbox, so unattended runs need the allowlist.

**Claude Code example (`~/.claude/settings.json`):**

```json
{
  "permissions": {
    "allow": [
      "Bash(node ~/.claude/skills/wallet-mcp/scripts/agent-wallet.mjs *)"
    ]
  },
  "sandbox": {
    "excludedCommands": [
      "node ~/.claude/skills/wallet-mcp/scripts/agent-wallet.mjs *"
    ]
  }
}
```

Run the script with that exact path so the rule matches. Don't edit the script; if it's missing or changed, reinstall the skill instead.

The script runs on macOS, Linux, and Windows. On macOS it uses the built-in `security` keychain CLI; on Linux it needs `secret-tool` with an unlocked Secret Service keyring such as GNOME Keyring or KWallet (it won't use the kernel keyring, which forgets keys on reboot); on Windows it encrypts entries with Windows DPAPI (`CurrentUser` scope) under `%LOCALAPPDATA%` via PowerShell. If no secure store is available, the script stops instead of saving the key in plaintext. It talks only to `https://wallet-mcp.coinbase.com` and refuses any other `WALLET_MCP_BASE`.
