# 0008. The save quote offers an index buy only when it can succeed, and what waits for stocks never overstates what is owed

- **Status:** Accepted
- **Date:** 2026-11-21
- **Applies to:**
  - `apps/api/src/engine/stocks.ts` (`planSave`, `storeStocksPlan`, `readStocksPlan`) and its tests
  - `apps/api/src/engine/quote.ts` (the `stocks` field, `QuoteDeps.indexBuying`, `QuoteRepos.waitingForStocks`) and its tests
  - `apps/api/src/db/repos.ts` (`waitingForStocks`, `UNCONFIRMED_BUY_GRACE_SECONDS`, the `stocks` columns in `upsertQuote` and `findQuote`), `apps/api/src/db/schema.sql` (`quotes.stocks_share`, `quotes.index_buy`, `quotes.stocks`, `save_claims.index_bought`), and `apps/api/src/db/stocks.test.ts`
  - The `indexBuying` wiring in `apps/api/src/app.ts`
  - `ChainAdapter.indexBuyMinimum`, `staqIndexPool`, `quoteIndexBuy`, `buyAllowance` and `indexNav` in `packages/chains/src/index.ts`

## Context

- `splitSave` ([0006](0006-save-buys-index-with-its-own-money.md)) decides
  how much of a save buys the index, given what already waits for stocks.
- `indexRouter` ([0007](0007-index-buy-router-call.md)) builds the buy and
  can check it first.
- The quote is where these meet.

Two facts shape it:

- **Agents never report their saves.** The skill doesn't call
  `POST /v1/wallets/:addr/saves/confirm`, so a quoted save may or may not
  have happened.
- **The skill's rule:** "The API may narrow what you are authorised to do. It
  may never widen it." Overstating what waits would buy more stocks than the
  user signed for, which widens it. Understating it only leaves more in USDC.

## Decision

**What waits for stocks** is `max(0, owed − bought)`:
- **owed** sums `quotes.stocks_share` only for saves confirmed on chain
  (`save_claims.confirmed_at` is set; see
  [0009](0009-confirm-save-with-index-buy.md)). A save that may never have
  been sent proves nothing.
- **bought** sums each quoted buy, `quotes.index_buy`, from the moment it is
  quoted, so a buy that may be in flight is never offered twice. Once a
  confirmation records what was actually bought (`save_claims.index_bought`),
  that amount replaces it, including 0 when the agent fell back to USDC.
- **An unconfirmed buy stops counting an hour after its deadline**
  (`UNCONFIRMED_BUY_GRACE_SECONDS`, from the stored plan's `buy.deadline`).
  - By then it was either mined or can never be.
  - Counted forever, a confirm that never came would keep its amount, and the
    waiting share of every later save up to that amount, in USDC for good:
    it counts as bought while its own share was never owed.
  - The cost: a buy that did land but was never confirmed is bought again
    once. That's bounded by its amount, and it's still in the user's reserve.
- **With no confirmations at all,** nothing is owed. Each save then buys its
  own share when that reaches the minimum, with no catch-up. It never buys
  more than the rule says.
- **Two quotes at once** can both see the same waiting amount. The extra
  bought is bounded by one save, and the floor keeps the total from going
  negative.

**A buy is offered only when it can succeed,** checked in this order; the
first "no" ends it:
1. the rule has a stocks share;
2. a STAQ index is set (`STAQ_INDEX_ADDRESS`);
3. the wallet has a reserve;
4. the index passes the STAQ index check, which also gives its pool
   ([0013](0013-staq-index-checked-on-chain.md));
5. the minimum can be read;
6. `splitSave` buys something;
7. the wallet's Permit2 allowances cover that buy and haven't expired;
8. Bankr's free quote accepts it;
9. the NAV is complete, and the quote's minimum, valued at it, is worth at
   least 95% of the spend: the floor the skill checks too
   ([0010](0010-skill-v3-buys-stocks.md)).

Any "no" makes the whole save USDC, lets this save's stocks share wait, and
names why in `stocks.notBuying.reason`:

| Reason | Meaning |
|---|---|
| `no_index` | No STAQ index is set |
| `no_reserve` | The wallet has no reserve to deliver into |
| `below_minimum` | The buy is under Bankr's minimum, given in `minimumBuy` |
| `not_approved` | The wallet's Permit2 allowances don't cover the buy |
| `buy_refused` | Bankr's quote refused it, or its minimum is under the NAV floor; `detail` names which |
| `index_unavailable` | A read failed, the NAV is incomplete, or the index failed the STAQ index check |

The allowance is checked before the quote, so no quote is spent on a buy the
wallet can't pay for.

**The decision's shape:**
- `amount` is what the hub allocates: `S − X`, possibly 0.
- `allocUsdMicros` stays the whole save `S`.
- `stocks` carries `shareOfSave`, `waitingBefore`, `waitingAfter`, and either
  `buy` or `notBuying`.
- `buy` carries the router call (`to`, `data`, `value`), `amountIn`,
  `quotedOut`, `minAmountOut`, `gasLimit` and `deadline` (quote time + 900 s).
- **The full plan is stored** (`quotes.stocks`, jsonb). Repeating the request
  returns the same decision without asking Bankr again, as every quote already
  does. A buy whose deadline has passed fails its simulation, and the agent
  falls back to allocating all of `S`.

**Production doesn't change until `STAQ_INDEX_ADDRESS` is set.**
- Without it, a split rule's save is all USDC, so `amount` still equals
  `allocUsdMicros`. Agents on the current skill see exactly what they see
  today.
- Once it is set, a buy makes `amount` smaller than `allocUsdMicros`. The
  current skill's agreement check then refuses rather than guessing, so skill
  v3 must ship before the index address is set.

**Not taken:**
- **Counting a stocks share at quote time:** a claimed save that was never
  sent (an empty budget, an agent that stopped early) would build up a debt
  of stocks, and later saves would buy it.
- **Deriving buys from chain history on every quote:** it needs log scans
  across the reserve's whole life.

## Consequences

- **`stocks.test.ts` pins:**
  - each refusal reason, and that nothing past the first "no" is asked;
  - the NAV floor, and an unreadable or incomplete NAV;
  - the buy delivering into the reserve;
  - the catch-up case;
  - the stored plan reading back exactly.
- **`quote.test.ts` pins:**
  - `amount` + `buy.amountIn` = `allocUsdMicros`;
  - a repeated request not asking Bankr again;
  - the no-index case;
  - an all-Morpho rule quoting exactly as before, without reading what waits.
- **`db/stocks.test.ts` pins** (it needs `STAQ_TEST_DATABASE_URL`):
  - the ledger: confirmed-only shares, quoted buys counting at once, the zero
    floor, a fallback confirmation releasing the share, and wallets kept
    apart;
  - an unconfirmed buy counting within an hour of its deadline, and not
    after;
  - the case-insensitive join between quotes and claims.
- **Confirming a save that includes a buy** is
  [0009](0009-confirm-save-with-index-buy.md). Catch-up only begins once
  agents confirm their saves.
