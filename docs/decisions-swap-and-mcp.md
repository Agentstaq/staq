# What we decided: swaps, stocks and the MCP

23 December 2026. Everything here is on the branch `claude/lucid-newton-8hzzqs`.
**Nothing is live yet.**

## In short

- STAQ earns from **movement**, mainly a 0.5% swap fee, not only from interest.
- People can swap and save in one go, on the web and through the MCP.
- The MCP works with every AI. **ChatGPT can only look things up.**
- STAQ never holds a user's money or keys.
- The paid plan waits.

## How STAQ earns

| Source | Decision | Status |
|---|---|---|
| **Swaps** | 0.5% of each swap, paid in USDC to STAQ's Safe | Built |
| **$DOZEN stocks** | No extra fee. STAQ already gets 0.3% of every trade, out of the index's own 1% | Built |
| **Interest** | 10% of the interest savings earn, never of what was saved | Already live |
| **Paid plan** | For the future | Not started |

**Why swaps come first:** 10% of interest alone needs about $218 million in savings
to earn $1 million a year. A 0.5% swap fee needs about 17,000 people swapping
$1,000 a month.

**The catch with $DOZEN:** it can be traded only while all of its stocks have a
fresh price. Over 21 to 23 December, 14 of 33 checks could buy. That limits what it
can earn, and the price feeds are outside our control.

## How a swap works

- **One transaction does everything.** The fee goes to STAQ, the saved slice goes to
  the user's savings, and the rest is swapped into the user's wallet. A first swap
  also needs a few setup approvals.
- **Nothing to remember.** The save is part of the swap, so an agent can't forget it.
- **Tokens:** USDC, ETH, cbBTC, AERO, VIRTUAL, BNKR and DOZEN, with USDC always on
  one side.
- **Limits:** $1 to $1,000 a swap, and up to half of it can be saved.

## What each AI can do

| AI | Can do | Why |
|---|---|---|
| **ChatGPT and Codex** | Look up savings and stocks | OpenAI's [developer terms](https://openai.com/policies/developer-apps-terms/) don't allow connectors that help move crypto |
| **Claude, Grok, Cursor and others** | Everything | The user adds STAQ by its address and approves each action |
| **Personal agents** | Everything, including following a standing instruction from their owner | No platform rules apply |

- The MCP is for every AI. **Bankr stays on the skill,** and we adapt the MCP for
  them only if they ask.
- Being listed in Claude's official directory needs Anthropic's written permission.

## Security

- **Only the user's wallet can withdraw,** and the money goes only to that wallet.
- **Every transaction is tested first.** If it would fail, it isn't sent.
- **Prices are checked against an independent source.** A swap more than 3% worse is
  refused, and the user's minimum is enforced on chain.
- **Permission to spend** is for the exact amount and ends after 30 minutes.
- **The web page builds its own transactions,** so a hacked STAQ server can't
  change them.
- **Swaps can be switched off** in the MCP without stopping saving.

**Still weak:**
- There has been no outside audit.
- If the MCP server were hacked, it could hand an agent a bad transaction. The
  wallet's own approval is the last defence.

## Before launch

1. Get legal advice on charging swap fees and on tokenized stocks.
2. Check Grok's terms, which I couldn't open.
3. Pay for a Base connection, because the free ones refuse requests when busy.
4. Deploy the API, then the MCP.
5. Make one small real swap each on Claude, Grok and the web page.
6. Get an audit before raising any limit.

**Merging this branch to `master` publishes the swap page** at agentstaq.xyz/swap. It
isn't linked from the menu and asks search engines not to list it.

## Technical records

- [0024: a swap carries the fee and the save](adr/0024-swaps-carry-the-fee-and-the-save.md)
- [0025: each AI gets the tools its platform allows](adr/0025-each-ai-gets-the-tools-its-platform-allows.md)
- [0023: how the MCP answers](adr/0023-the-mcp-returns-one-checked-next-step.md)
