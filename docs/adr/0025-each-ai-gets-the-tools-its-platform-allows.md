# 0025. Each AI gets the tools its platform allows

- **Status:** Accepted
- **Date:** 2026-12-23
- **Applies to:**
  - `apps/mcp/src/profiles.ts`, `apps/mcp/src/schema.ts`
  - `apps/mcp/src/mcp.ts`, `apps/mcp/src/app.ts`
  - the ChatGPT steps in `apps/frontend/site/agents/SKILL.md` and `index.html`

## Context

- OpenAI's developer terms bar apps and connectors from starting or helping with
  crypto transfers and investment trades. Saving, withdrawing and swapping all count.
- Claude and Grok accept a connector the user adds by its address. Agents people
  run themselves have no platform rules.
- A real client named itself only when it connected. Later requests carried no name.
- Some AIs reject schema keywords such as `$schema`, `pattern` and
  `exclusiveMinimum`.

## Decision

- **ChatGPT is view only.** It gets `staq_status` and `staq_stocks`, both read
  only, and no answer holds a transaction, a message to sign, or a next step.
- **The `/agents` skill tells ChatGPT's chat the same:** look things up, connect no
  wallet, and send the user to another AI for trades and savings.
- **View only wins over the address used.** Anything that names itself OpenAI,
  ChatGPT or Codex is view only on every path. The first answer sets a session
  id that keeps the whole connection view only.
- **Everyone else gets every tool,** with notes for Claude and Grok picked from
  how they introduce themselves, or from `/claude/mcp` and `/grok/mcp`.
- **`/agent/mcp` is for agents people run themselves.** A standing instruction
  from the user counts as their yes, within its limits. It is never assumed.
- **Schemas use only `type`, `description`, `enum`, `items`, `properties`,
  `required`, `minItems` and `maxItems`.** The server still checks everything else.

## Consequences

- Detection by name is a courtesy, not a wall: a client can hide its name. ChatGPT
  users should be given `/chatgpt/mcp`, which is view only whoever calls.
- The view-only tools must stay free of transactions and invitations to make one.
- `app.test.ts` pins the tools, notes and schemas each AI gets.
