# 0023. The MCP returns one checked next step and holds nothing

- **Status:** Accepted
- **Date:** 2026-12-23
- **Applies to:**
  - `apps/mcp/`
  - `POST /v1/wallets/:addr/saves/confirm` in `apps/api/src/app.ts`
  - the `mcp` service in `infra/selfhost/docker-compose.yml`

## Context

- The skill works only for agents that can load files and run commands. Agents
  that only chat need tools.
- The skill's safety checks are prose an agent may skip.
- Agents and wallets differ: some batch calls, some send one at a time, some
  can't sign messages.
- `eth_simulateV1` answered in 150 to 200 ms on both public Base nodes, carried
  state from one call to the next, and gave the revert reason.
- On a fork of Base, a withdrawal passed simulation and then ran out of gas: the
  wallet's estimate was 481,662, and vault interest had accrued by the next
  block. With more gas the same call succeeded.
- The API confirmed only saves claimed with a signature, so a save made without
  one never counted in the user's total.

## Decision

- **Every answer has one `next` step,** with the tool and arguments that follow
  it. An agent needs no other knowledge of STAQ.
- **The server is stateless, with no login and no keys.** `staq_setup` and
  `staq_stop` work out what is left from the chain and the stored rule, so
  calling them again is safe.
- **It returns only calls to the pinned hub, USDC `approve` for that hub, and the
  user's own reserve,** never the user's trade. The one exception is a STAQ swap
  ([0024](0024-swaps-carry-the-fee-and-the-save.md)), which adds Permit2 and
  Uniswap's router.
- **It doesn't trust the API.** The reserve comes from the hub on chain, the
  trade is read and valued from its receipt, and `checkSave` compares the two. A
  trade priced from the ETH feed may differ by 5%, because the quote can be older.
- **Every set of calls is simulated from the user's wallet first.** One that would
  fail is explained, not returned. If only the vault deposit fails, the save goes
  without it.
- **Every call carries a gas limit of 150% of what the simulation used.**
- **No ETH is a warning, not a refusal,** because a wallet may have its gas paid,
  and STAQ must not stand in the way of a withdrawal.
- **A wallet that can't sign can't set up over a different or paused stored
  rule.** The stored rule would still decide, so "saving is on" would be false.
- **Finishing a setup names the budget and the risk,** and keeps a budget the
  user already set.
- **A vault short of cash delays only what is in the vault.** Stocks and idle USDC
  are withdrawn, and the answer says how much stays.
- **The stored rule wins.** A percentage passed by an agent counts only for a
  wallet with no stored rule.
- **Missed saves go as separate transactions,** because one transaction can
  confirm only one save.
- **The API confirms an unclaimed save when the hub has recorded its `ref`.** Only
  the wallet itself can use its `ref`, and the hub accepts each one once.
- **It is built for every agent** ([0025](0025-each-ai-gets-the-tools-its-platform-allows.md)).
  Bankr stays on the skill.

## Consequences

- An agent can still ignore the calls it is given. If this server were taken
  over it could return a bad call, so agents and wallets should show what they sign.
- Wallets with no stored rule get no catch-up and don't appear in STAQ's history.
- `staq_now` makes a new save each time it is called.
- The RPC must support `eth_simulateV1`.
- `staq.test.ts` pins the checks, `app.test.ts` pins the protocols, and
  `confirm.route.test.ts` pins confirming without a claim. `e2e.fork.ts` and
  `swaps.fork.ts` need a fork, so CI doesn't run them.
