# 0021. A skip that can pass is asked again, and a trade's ETH leg is read from the wallet's balance

- **Status:** Accepted
- **Date:** 2026-12-23
- **Applies to:**
  - `apps/api/src/engine/retryable.ts`, `apps/api/src/engine/quote.ts` (`quote`, `isRetryable`), `apps/api/src/db/repos.ts` (`upsertQuote`)
  - `packages/chains/src/verify.ts` (`resolveAction`, `userOperations`, `otherNativeLeg`, `nativeBalanceChange`), `packages/chains/src/addresses.ts` (`ENTRY_POINTS`)

## Context

- Every quote was stored for good, skips included. A trade asked about before its
  receipt arrived was `tx_pending` forever, and one made with too little USDC was
  never saved after the wallet was funded.
- Anyone can call `POST /v1/quotes`. A stranger naming someone else's trade
  stored `not_wallet_tx` for it, and the owner's save was then refused.
- Only WETH's `Deposit` and `Withdrawal` logs showed an ETH leg. Uniswap v4 pays
  native ETH with no log, so USDC to ETH read as a `send`, ETH to a token as no
  trade, and sending ETH as nothing at all.
- A bundle can hold several wallets' operations. Only the first was read.

## Decision

- **Retryable skips are computed again:** `tx_pending`, `unpriceable`,
  `insufficient_balance`, `not_deployed` and `not_wallet_tx`. Every other skip is
  final, `disabled` and `no_rule` included, so a trade made while saving was off
  is never saved later.
- **An allocation never changes.** The `UPDATE` in `upsertQuote` can only replace
  a skip, and a stranger's skip gives way only to the owner's allocation. When
  two first quotes race, both answer with the stored one.
- **The ETH leg is the wallet's balance change over the trade's block,** with the
  gas the wallet itself paid added back. It is read only when the logs show one
  side of a trade, or none.
  - **For a smart wallet that pays its own gas, its EntryPoint deposit counts as
    part of the balance.** Gas can come out of an earlier deposit, and what is
    left of a prefund stays there. Without the deposit, either one looked like
    ETH traded: a USDC send read as a `buy`, and a claim as a `sell`. On 100
    self-paid operations read from Base on 2026-12-23, balance plus deposit moved
    by exactly the gas cost in 98. The other 2 moved more ETH than gas. By
    balance alone, all 11 on EntryPoint v0.6 were misread.
  - If the balance can't be read, a trade with a token coming in is `unpriceable`
    and is asked again. An ordinary wallet's ETH send still shows in the
    transaction's `value`.
  - A token going out with no readable balance counts as a `send`, as before.
- **The wallet's own operation is the one that counts,** wherever it sits in the
  bundle, and in a shared bundle only its own logs do. EntryPoints v0.8 and v0.9
  are recognised.
- **Not taken: pricing token-to-token swaps.** There is no price source that
  can be trusted for an arbitrary token, so those still skip as `unpriceable`.

## Consequences

- An RPC that keeps no past balances makes some ETH trades `unpriceable`.
  publicnode and mainnet.base.org both answered 400,000 blocks back on
  2026-12-23.
- Another payment of ETH to the wallet in the same block counts toward the leg.
- `quote.test.ts`, `verify.test.ts` and `db/saveClaims.test.ts` pin all of this.
