# 0018. Reserve setup needs only a little USDC, and `/activate` says so before it fails

- **Status:** Accepted
- **Date:** 2026-12-08
- **Applies to:** `apps/api/src/reserve/service.ts` (`prepareActivation`), `apps/api/src/reserve/undeployed.test.ts`, `skill/staq/references/claiming.md`, `skill/staq/evals/evals.json`

## Context

- Users reported they could not set up saving. `/activate` answers with two
  calls the user's wallet sends: `USDC.approve(hub, 1)` and
  `StaqHub.allocate(USDC, 1, ref)`. `allocate` pulls 0.000001 USDC from the
  wallet, so a wallet with no USDC reverts on the second call:
  `ERC20: transfer amount exceeds balance` (simulated on 2026-12-08 against
  live Base for an empty wallet; the approval passes, `allocate` reverts).
- `/activate` handed out those calls without checking, so the agent sent a
  transaction that could only fail, and the user saw "can't deploy".
- An agent then explained it wrongly: that setup needs 0.002 ETH, read from
  `limits.minGasBufferWei` in `/v1/health`, and that the operator needs gas to
  deploy reserves. Neither is true.

## Decision

- **`/activate` checks the wallet's balance of the token first.** With less
  than the one base unit the setup moves, it returns the skip
  `insufficient_balance` with a plain detail: add any amount, even $0.01, then
  run the setup again. It never returns steps that are certain to revert.
- **The skill tells the agent what to say**, in the user's words, and what not
  to suggest (ETH, gas, contacting STAQ). An eval covers it.
- **The facts, for anyone explaining a failed setup:**
  - Setup needs 0.000001 USDC and gas for two calls, under a cent on Base.
  - `minGasBuffer` is checked only by `StaqHub.allocateNative`, a save paid in
    ETH. Setup uses `allocate`, which never checks it, and STAQ never asks a
    wallet to save ETH.
  - Only the owner's wallet can deploy its reserve: the hub derives it from
    `msg.sender`. STAQ's operator never sends a setup; its gas pays for vault
    deposits.

## Consequences

- A wallet without USDC is told what to do instead of failing on chain.
- A wallet holding exactly 0.000001 USDC can still set up; the check is for
  none, not for a minimum budget.
- The skill text reaches Bankr's agents only when it is submitted again; until
  then the API's own detail carries the message.
