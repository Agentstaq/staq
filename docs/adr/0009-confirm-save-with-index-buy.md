# 0009. A save that includes an index buy is confirmed by its own transactions, and records what was actually bought

- **Status:** Accepted
- **Date:** 2026-11-21
- **Applies to:**
  - `apps/api/src/engine/confirm.ts` (`isIndexBuy`, `checkReportedSave`) and `confirm.test.ts`, with its fixture `index-buy.fixture.json`
  - `POST /v1/wallets/:addr/saves/confirm` in `apps/api/src/app.ts` (`confirmSchema`) and `apps/api/src/confirm.route.test.ts`
  - `apps/api/src/db/repos.ts` (`confirmSave`, and `confirmed_at` in `claimSave`, `savedTotals` and `waitingForStocks`), `apps/api/src/db/schema.sql` (`save_claims.buy_tx` and its unique index), and `apps/api/src/db/stocks.test.ts`

## Context

- Under a split rule the quote can now say "buy X of the index, allocate
  S − X" ([0008](0008-save-quote-buys-index.md)). One save is then up to two
  transactions.
- What waits for stocks counts a save's stocks share only once that save is
  confirmed, and counts a quoted buy until a confirmation records what was
  really bought. Without confirmations, catch-up never starts.
- **Bankr wallets can be ERC-4337 smart accounts.** For a bundled UserOp,
  `tx.from` is the bundler, not the wallet (see the EntryPoint note in
  `packages/chains/src/addresses.ts`). A smart account may also batch the
  buy and the allocate into one transaction.
- The buy was captured on a fork of Base on 2026-11-21: $5 of MAG7, block
  60271216, which delivered 2.606 MAG7 into the reserve against a quoted
  minimum of 2.580. The receipt is the test fixture.

## Decision

**One endpoint, one report per save.** The request is `sourceTxHash` plus
`saveTxHash`, `buyTxHash` or both. At least one is required.

| What was quoted | What is reported | Result |
|---|---|---|
| No buy | The save of `amount` | Saved, as before |
| A buy, `amount` > 0 | The buy, and the save of S − X | Saved; `indexBought` = X |
| A buy, `amount` = 0 | The buy alone | Saved; `indexBought` = X |
| A buy | No buy, and the save of the whole S | Saved; `indexBought` = 0 (the agent fell back) |

Anything else is refused with `409`:

| Error | Meaning |
|---|---|
| `not_the_buy` | The buy doesn't match the quote, or the quote offered no buy |
| `not_the_save` | The allocate doesn't match what should have been allocated |
| `save_missing` | A buy without the allocate of the rest, or nothing to check |
| `unexpected_save` | An allocate reported for a save the quote made all buy |

**A buy that reverted is no buy.**
- Its receipt is set aside before any check. A save reported with a reverted
  buy and the whole S allocated confirms as a fallback, with `indexBought` 0.
- A reverted transaction can never change, so setting it aside is safe.
- A buy with no receipt is still refused (`receipt_unavailable`): it might
  yet be mined.
- `buy_tx` is recorded only for a buy that counted.

**A buy matches its quote when its receipt:**
- succeeded, and was mined no earlier than the trade;
- has a USDC `Transfer` from the wallet of exactly `amountIn`;
- has index `Transfer`s into the reserve adding up to at least
  `minAmountOut`.

It does not check `tx.from`. The Universal Router pays through Permit2 only
from its caller, so a USDC payment from the wallet in the same transaction
that delivers into the reserve proves the wallet made the buy, whether it's
an EOA or a smart account. That's the same standard the save check already
uses.

**What is recorded:**
- `saved_usd_micros` is the whole save S, since both parts landed in the
  reserve.
- `index_bought` is the quoted `amountIn`, which the receipt proves was paid
  exactly, or 0 on a fallback.
- `buy_tx` sits beside `save_tx`.
- `confirmed_at` now marks a confirmation, because an all-buy save has no
  `save_tx`. Claims, lifetime totals and what waits for stocks all key on it.

**A transaction counts once:**
- `buy_tx` is unique, like `save_tx`.
- A transaction confirmed as a buy for one save can't be the save of
  another, or the other way round. This is checked inside the same `UPDATE`.
- The same transaction may be both the buy and the save of one claim, so a
  smart account's batch confirms.

**Not taken:**
- **Requiring `tx.from` to be the wallet:** it refuses every Bankr smart
  account.
- **A separate endpoint for the buy:** a save is one unit. Two calls would
  leave half-confirmed saves for the ledger to reason about.
- **Taking the bought amount from the request:** the amount always comes
  from the quote, proven by the receipt.

## Consequences

- **`confirm.test.ts` pins,** on the real fork receipt:
  - the buy is recognised;
  - another amount, reserve, index or wallet is not;
  - a reverted buy, one under the minimum, or one before the trade is not;
  - every row of both tables above;
  - a reverted buy set aside, with or without a quoted buy;
  - a smart account's batched transaction.
- **`confirm.route.test.ts` pins the endpoint:**
  - a buy plus the rest;
  - a fallback;
  - a buy the quote never offered;
  - a reverted buy reported with the whole save, confirmed with nothing
    bought and no `buy_tx`;
  - the unchanged plain save;
  - an empty report refused.
- **`db/stocks.test.ts` pins,** with `STAQ_TEST_DATABASE_URL`:
  - an all-buy save confirmed once, and repeat-safe;
  - one buy for one save;
  - no transaction counted both ways;
  - the batched transaction.
- **The skill must call this endpoint after every save.** Until skill v3
  does, nothing is confirmed in production, so each save buys only its own
  share.
