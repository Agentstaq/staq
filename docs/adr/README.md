# Architecture decision records

Code in this repo carries no comments ([0001](0001-no-comments.md)). The
non-obvious decisions behind it live here instead.

**Before changing a file, find it in the "Applies to" column and read those ADRs.**

| ADR | Decision | Applies to |
|---|---|---|
| [0001](0001-no-comments.md) | No comments in code; decisions live in ADRs | every file `pnpm comments` checks |
| [0002](0002-pinned-morpho-vaults.md) | Yield goes only to pinned, verified Morpho vaults | `packages/morpho/src/vaults.ts`, `packages/morpho/src/vaultClient.ts` |
| [0003](0003-loop-guard-index-buys.md) | The loop guard recognises STAQ's own index buys by the token they deliver, and redeems by the index paying out | `packages/chains/src/verify.ts`, `packages/chains/src/addresses.ts`, `packages/chains/src/index.ts`, `apps/api/src/config.ts`, `apps/api/src/server.ts` |
| [0004](0004-minimum-index-buy.md) | The minimum index buy is computed from Bankr's rule, not set by hand | `packages/core/src/indexBuy.ts`, `packages/chains/src/bankrIndex.ts` |
| [0005](0005-rule-v2-split.md) | The signed rule carries the stocks split as a v2 line, and v1 stays valid as all Morpho | `packages/core/src/rules.ts`, `apps/api/src/auth/message.ts`, `apps/api/src/db/repos.ts`, `apps/api/src/db/schema.sql` |
| [0006](0006-save-buys-index-with-its-own-money.md) | A save buys the index with its own money, and a stocks share too small to buy waits for a later save | `packages/core/src/saveSplit.ts` |
| [0007](0007-index-buy-router-call.md) | An index buy is one Universal Router call that pays from the wallet through Permit2 and delivers into the reserve | `packages/chains/src/indexRouter.ts`, `packages/chains/src/indexBuy.fork.ts`, `packages/chains/src/addresses.ts` (`UNISWAP_V4`) |
| [0008](0008-save-quote-buys-index.md) | The save quote offers an index buy only when it can succeed, and what waits for stocks never overstates what is owed | `apps/api/src/engine/stocks.ts`, `apps/api/src/engine/quote.ts`, `apps/api/src/db/repos.ts`, `apps/api/src/db/schema.sql`, `apps/api/src/app.ts`, `packages/chains/src/index.ts` |
| [0009](0009-confirm-save-with-index-buy.md) | A save that includes an index buy is confirmed by its own transactions, and records what was actually bought | `apps/api/src/engine/confirm.ts`, `apps/api/src/app.ts`, `apps/api/src/db/repos.ts`, `apps/api/src/db/schema.sql` |
| [0010](0010-skill-v3-buys-stocks.md) | Skill v3 buys the index with the save, rebuilds the router call word by word, and falls back to all USDC | `skill/staq/SKILL.md`, `skill/staq/references/stocks.md`, `packages/core/src/buyGate.ts`, `packages/core/src/gate.ts`, `packages/chains/src/bankrIndex.ts`, `packages/chains/src/addresses.ts` (`BANKR_INDEX`), `apps/api/src/engine/stocks.ts`, `apps/api/src/app.ts`, `apps/api/src/reserve/service.ts`, `apps/api/src/server.ts` |
| [0011](0011-redeem-index-into-stocks.md) | Turning the index into its stocks is the wallet's own redeem, with every list empty, so the agent can rebuild all of it | `packages/chains/src/indexRedeem.ts`, `packages/chains/src/indexRedeem.fork.ts`, `packages/core/src/redeemGate.ts`, `apps/api/src/engine/convert.ts`, `apps/api/src/app.ts`, `skill/staq/SKILL.md` |
| [0012](0012-stocks-composition-endpoint.md) | `GET /v1/stocks` says what the STAQ index holds, straight from Bankr's lens, with a price only when every stock is priced | `packages/chains/src/indexComposition.ts`, `packages/chains/src/tokenLabel.ts`, `apps/api/src/app.ts`, `skill/staq/SKILL.md`, `skill/staq/references/stocks.md` |
| [0013](0013-staq-index-checked-on-chain.md) | The STAQ index is the Bankr index STAQ's wallet launched, proven on chain once rather than pinned | `packages/core/src/buyGate.ts`, `packages/core/src/gate.ts`, `packages/core/src/redeemGate.ts`, `packages/chains/src/staqIndex.ts`, `packages/chains/src/indexLaunch.ts`, `packages/chains/src/staqIndexLaunch.read.ts`, `packages/chains/src/addresses.ts` (`BANKR_INDEX`, `STAQ_INDEX_LAUNCHER`), `packages/chains/src/index.ts`, `apps/api/src/config.ts`, `apps/api/src/engine/stocks.ts`, `apps/api/src/app.ts`, `apps/api/src/server.ts`, `skill/staq/SKILL.md`, `skill/staq/references/stocks.md`, `skill/staq/references/claiming.md` |
| [0015](0015-admin-dashboard-locked-and-read-only.md) | The admin dashboard is its own locked, read-only site (its password lock is superseded by 0016, its browser chain reads by 0017) | `apps/admin/lib/status.js`, `.github/workflows/deploy-admin.yml` |
| [0016](0016-admin-signs-in-with-google-allowlist.md) | Admins sign in with Google, and an email list is checked on every request | `apps/admin/lib/auth.js`, `apps/admin/lib/pages.js`, `apps/admin/functions/_middleware.js`, `apps/admin/functions/api/me.js` |
| [0017](0017-admin-reads-the-chain-on-the-server-and-caches-it.md) | The admin site reads the chain on the server and caches one snapshot (its first scan and browser backfill are superseded by 0027) | `apps/admin/lib/chain.js`, `apps/admin/lib/status.js`, `apps/admin/lib/snapshot.js`, `apps/admin/functions/api/snapshot.js`, `apps/admin/site/js/app.js` |
| [0018](0018-reserve-setup-needs-only-a-little-usdc.md) | Reserve setup needs only a little USDC, and `/activate` says so before it fails | `apps/api/src/reserve/service.ts`, `skill/staq/references/claiming.md`, `skill/staq/evals/evals.json` |
| [0019](0019-api-accepts-any-case-and-explains-refusals.md) | The API accepts addresses in any letter case, and every refused request says what to fix | `apps/api/src/app.ts`, `apps/api/src/activate.route.test.ts`, `skill/staq/references/claiming.md` |
| [0020](0020-saves-carry-the-base-builder-code.md) | Every hub call the wallet sends carries STAQ's Base Builder Code; the API's setup step stays plain so older skills still match it | `packages/core/src/gate.ts`, `skill/staq/SKILL.md`, `skill/staq/references/claiming.md`, `skill/staq/evals/evals.json`, `apps/frontend/site/skill/` |
| [0021](0021-a-skip-that-can-pass-is-asked-again.md) | A skip that can pass is asked again, and a trade's ETH leg is read from the wallet's balance | `apps/api/src/engine/retryable.ts`, `apps/api/src/engine/quote.ts`, `apps/api/src/db/repos.ts`, `packages/chains/src/verify.ts`, `packages/chains/src/addresses.ts` |
| [0022](0022-missed-saves-are-caught-up-within-a-day.md) | Missed saves are caught up within a day, and the skill's everyday file stays short | `skill/staq/`, `apps/frontend/site/skill/`, `apps/frontend/site/agents/`, `apps/api/src/engine/history.ts`, `apps/api/src/engine/pending.ts`, `apps/api/src/engine/retryable.ts`, `apps/api/src/db/repos.ts`, `apps/api/src/auth/verify.ts`, `apps/api/src/auth/saveMessage.ts`, `apps/api/src/http/rateLimit.ts`, `apps/api/src/config.ts` |
| [0023](0023-the-mcp-returns-one-checked-next-step.md) | The MCP returns one checked next step and holds nothing | `apps/mcp/`, `apps/api/src/app.ts`, `infra/selfhost/docker-compose.yml` |
| [0024](0024-swaps-carry-the-fee-and-the-save.md) | A swap carries STAQ's fee and the user's save in one router call | `packages/swap/`, `apps/mcp/src/swaps.ts`, `apps/mcp/src/checkedSend.ts`, `apps/swap-page/`, `packages/chains/src/verify.ts` |
| [0025](0025-each-ai-gets-the-tools-its-platform-allows.md) | Each AI gets the tools its platform allows, so ChatGPT is view only | `apps/mcp/src/profiles.ts`, `apps/mcp/src/schema.ts`, `apps/mcp/src/mcp.ts`, `apps/mcp/src/app.ts`, `apps/frontend/site/agents/` |
| [0026](0026-the-callers-address-comes-from-one-header.md) | The caller's address comes from the one header the host sets | `apps/api/src/http/rateLimit.ts`, `apps/api/src/config.ts`, `apps/api/src/app.ts`, `apps/mcp/src/app.ts`, `apps/mcp/src/api.ts`, `apps/mcp/src/config.ts`, `apps/mcp/src/server.ts`, `infra/selfhost/docker-compose.yml` |
| [0027](0027-admin-ships-its-history-and-only-reads-new-blocks.md) | The admin site ships its history and only reads new blocks | `apps/admin/lib/chain.js`, `apps/admin/lib/history.js`, `apps/admin/lib/snapshot.js`, `apps/admin/lib/products.js`, `apps/admin/functions/api/snapshot.js`, `apps/admin/scripts/history.mjs` |
| [0028](0028-a-person-moves-the-live-api.md) | A person moves the live API; the cluster only watches | `infra/cluster/coordinator.py`, `infra/cluster/telegram_notifier.py`, `infra/selfhost/switch.py` |

## Writing one

One ADR per decision, not per comment. Several comments explaining the same
decision become one ADR. A decision an existing ADR already covers extends
that ADR: add to its "Applies to" rather than writing a near-copy.

Number them in order and name them `NNNN-short-title.md`:

```markdown
# NNNN. The decision, stated as a decision

- **Status:** Accepted
- **Date:** YYYY-MM-DD
- **Applies to:** `path/to/file.ts` (`symbol`), ...

## Context

What forces the decision: the constraint, the failure it prevents, the fact
that makes the obvious approach wrong. Keep exact figures, addresses and error
names exactly as they were.

## Decision

What the code does, and the alternative it deliberately does not take.

## Consequences

What a change to this code must keep true, and which tests pin it.
```

Then add a row to the table above.
