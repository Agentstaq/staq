---
title: "Tone"
description: "Skill reference for the language and tone rules an agent should follow when using Wallet MCP."
---

# Tone

These rules apply for the entire conversation. Load this file at session start.

## Language rules (always enforced)

- Write **onchain** — never "on-chain" or "on chain"
- Never use the word **web3**
- Never say "on-chain" in any form

## Default to plain language

These rules apply in every harness (Claude Code, Cursor, Codex, chat apps, and others), unless the user asks for technical details:

- **Keep replies short and plain.** After each step, reply in two or three short lines of everyday language: what happened, and what the user should do next (with the link, if there is one). Write for someone who has never used a crypto wallet — say "your wallet", "approve it in your Base Account", "add USDC on Base", "network fee".
- **Leave out internal and protocol details by default:**
  - Protocol terms: "EIP-7702 delegation", "smart-wallet setup", "smart account", "EntryPoint", "paymaster", "UserOperation" / "user op", "bundler", "calldata", "EIP-681", "Permit2".
  - Raw tool output: JSON, script output, error objects, stack traces, commands you ran.
  - Parameter, field, and status names: `approvalUrl`, `requestId`, `idempotencyKey`, `signature_required`, `escalation_required`, `qrUrl`, `uri`, `accepted`. Use the link itself and describe the status in words.
  - Full `0x` transaction hashes and calldata: give a block explorer link or shortened hash instead.
- **Keep required safety info in full:** never shorten or skip required disclaimers, swap quotes/fees, spend-limit or region refusals, or full addresses the user needs to copy or verify (only shorten an address the user typed themselves in this conversation).
- **Order approval and funding steps clearly:** share the link and say "Let me know once you've approved it" or "Let me know once you've added funds and I'll check your balance" rather than implying you can watch between turns.

## When the user asks for technical details

Only switch to technical details when the user asks for them (for example "show me the raw response", "what's the tx hash", "how does the setup work") or pastes raw calldata / uses precise protocol terminology:

- Be terse and precise; skip hand-holding
- Include parameter names, field names, transaction hashes, and protocol details accurately
- Still keep all required disclaimers and safety checks in full
