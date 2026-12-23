# 0003. The loop guard recognises STAQ's own index buys by the token they deliver

- **Status:** Accepted
- **Date:** 2026-11-20
- **Applies to:**
  - `packages/chains/src/verify.ts` (`deliversToStaq`, `reportsToStaq`, `VerifyOptions.indexTokens`), `packages/chains/src/addresses.ts` (`STAQ_FEE_SAFE`)
  - `packages/chains/src/index.ts` (`BaseAdapterConfig.indexTokens`)
  - `apps/api/src/config.ts` (`STAQ_INDEX_ADDRESS`)
  - `apps/api/src/server.ts` (the adapter's `indexTokens`)
  - `packages/chains/src/verify.test.ts`

## Context

The loop guard skips STAQ's own transactions (`staq_tx`), so that a save never
counts as a trade and triggers another save. It finds them by looking for a STAQ
address (the hub, or the caller's reserve) among the contracts called, the
contracts that emitted logs, and the other side of the wallet's own transfers.

An index buy defeats all three. It goes through Bankr's Universal Router
(`0x6fF5693b99212Da76ad316178A184AB56D299b43`) with the reserve as the recipient:
- the wallet pays USDC to Uniswap v4's pool manager
  (`0x498581fF718922c3f8e6A244956aF099B2652b2b`);
- the pool manager pays the index token to the reserve.

The reserve is never called, emits nothing, and is never the wallet's
counterparty. A probe against Base confirmed that an index buy passed the guard
and classified as a send. Every save that buys the index would have triggered
another save.

## Decision

- A transaction is STAQ's own if one of STAQ's index tokens is transferred to a
  STAQ address (`deliversToStaq`), in addition to the existing checks.
- **Only the index tokens count.** Any other token a third party pays into the
  reserve in the same transaction is still not this wallet saving. That keeps
  the existing rule that a stranger's transfer doesn't implicate the wallet.
- **So does anything the Universal Router pays into a STAQ address** (added with
  [0024](0024-swaps-carry-the-fee-and-the-save.md)). A STAQ sell saves its slice
  that way, and without this rule the slice would be saved a second time. The
  router pays only what its caller told it to, so a stranger's own transfer in
  the same transaction still doesn't count.
- **A USDC transfer to STAQ's fee Safe marks a STAQ swap** (`reportsToStaq`, added
  with [0024](0024-swaps-carry-the-fee-and-the-save.md)). The user already chose
  what that swap saves, nothing included, so catch-up must not save from it. The
  transfer counts only from the wallet itself or the Universal Router, and an
  amount of zero counts too.
- **The index is configured once,** as `STAQ_INDEX_ADDRESS`, and the adapter
  hands it to the guard. The buy will read the same value, so the token STAQ
  buys and the token the guard recognises can't drift apart.
- **It's optional.** Without it nothing buys the index, so there is no buy to
  guard.
- **Turning the index into its stocks is STAQ's own move too** (`paysOutIndex`,
  added with [0011](0011-redeem-index-into-stocks.md)). A transaction in which
  one of the index tokens pays a transfer to the wallet is a redeem, or the
  collection of a stock it deferred. Without this rule a redeem reads as a
  `buy`: index shares out, stocks in. Then only the index being unpriceable
  would stop a save on it. A buy of the index into the wallet doesn't match:
  there the index comes from the PoolManager, not from the index itself.
- Not taken: treating any token that reaches the reserve as STAQ's. That would
  break the stranger rule. And Bankr's IndexHook alone can't say which token is
  STAQ's.

## Consequences

- Moving STAQ to a different index means keeping the old token in
  `indexTokens` until no buy of it can still be in flight.
- `verify.test.ts` pins:
  - an index buy into the reserve is `staq_tx`;
  - buying the index into the wallet itself is still the user's own `buy`;
  - a stranger's USDC into the reserve doesn't implicate the wallet, even with
    an index configured;
  - the adapter passes its index tokens to the guard. Removing the rule fails
    the first test, and dropping the pass-through fails the last.
  - the real redeem receipt from a fork of Base (`index-redeem.fixture.json`) is
    `staq_tx`, and is judged like any other transaction when no index is
    configured.
  - `indexRedeem.fork.ts` checks both directions on live fork receipts: a real
    MAG7 buy into the wallet still verifies as a trade, and the redeem is
    `staq_tx` (2026-11-21).
