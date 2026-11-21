# 0010. Skill v3 buys the index with the save, rebuilds the router call word by word, and falls back to all USDC

- **Status:** Accepted
- **Date:** 2026-11-21
- **Applies to:**
  - `skill/staq/SKILL.md`, `skill/staq/references/stocks.md`, `skill/staq/references/quotes.md`, `skill/staq/references/rules.md`, `skill/staq/references/claiming.md`, `skill/staq/evals/evals.json`
  - `packages/core/src/buyGate.ts` (`encodeIndexBuyCall`, `encodePermit2Approve`, `checkIndexBuy`, `planStocksSetup`)
  - `packages/core/src/gate.ts` (`checkSave`, `UntrustedQuote.stocks`, `AcceptedSave`, the three new refusal reasons)
  - `packages/chains/src/bankrIndex.ts` (`readIndexHolding`), `packages/chains/src/addresses.ts` (`BANKR_INDEX.lens`), `packages/chains/src/index.ts` (`indexHolding`)
  - `apps/api/src/engine/stocks.ts` (`savingsBuckets`), `apps/api/src/app.ts` (`/v1/wallets/:addr/summary`)
  - `apps/api/src/reserve/service.ts` (`prepareClaim`, `indexAddress`), `apps/api/src/server.ts`

## Context

- **Skill v2 refuses every quote that carries a buy.** It requires `amount` =
  `allocUsdMicros`, and a buy quote has `amount` = S − X
  ([0008](0008-save-quote-buys-index.md)). That refusal is safe, but it means
  `STAQ_INDEX_ADDRESS` can't be set until agents run a skill that understands
  buys.
- **The skill trusts only what it pins.** Every address it acts on is in its
  own table, never taken from an API response. Every call is rebuilt from known
  values and compared byte for byte. The STAQ index doesn't exist yet: the
  founder hasn't created it.
- **The router call is 1,156 bytes:** the selector `0x3593564c` and 36 words.
  - Five words change from buy to buy: the deadline, `amountIn` twice, the
    minimum out, and the recipient.
  - The pool words are fixed per index: the currency order, the fee, the tick
    spacing, the hook, the direction and the index.
  - MAG7's stable pool, read on 2026-11-21, has fee `0`, tick spacing `1` and
    hook `0x2Fd0ba044Faa96A9d1B0f010C0Dac3F696aA2888`.
- **The buy pays through Permit2 from the router's caller**
  ([0007](0007-index-buy-router-call.md)). So every wallet needs two
  approvals, once: `USDC.approve(Permit2)` and `Permit2.approve(USDC, router,
  amount, expiration)`.
  - `Permit2.approve` overwrites both the amount and the expiration.
  - Other apps, Uniswap's own included, set the same two approvals.
- **Measured gas:**

  | Stocks in the basket | Gas used |
  |---|---|
  | 4 | 1.57M |
  | 7 | 3.88M |
  | 12 | 4.00M |

  The quote's limit is twice the quoter's estimate: at most about 7.8M.
- **A buy has a deadline,** the quote time plus 900 s. The router refuses it
  after that.
- **Agents never called confirm.** Until now the skill didn't mention it, so
  `/summary`'s `lifetimeSavedUsdMicros` stayed 0 in production. The ledger
  releases a share that wasn't bought only on a confirmation.
- **IndexLens** (`0x0E19BDeB4EF2443413926b9Daa72E484f63BB72b`):
  - `navUsdE18(vault)` returns `(nav, circulating, navPerShareE18, complete)`.
  - `navPerShareE18` is the USD value of one base unit of shares, times
    1e18. MAG7 read `1903056762369517593`, with `complete` true, on
    2026-11-21.
  - Its source says `navUsdE18` never reverts.
- **The claim endpoint only knew the configured assets,** so a claim of the
  index answered "nothing to claim". `StaqReserveV2.claim` pays out any ERC-20.

## Decision

- **The skill pins the Universal Router, Permit2 and the Bankr index hook.**
  - The STAQ index row says "not set yet". Until a release of the skill names
    the index, stocks aren't offered, nothing is bought, and every save sends
    all of S through the hub (`checkIndexBuy` returns `index_not_pinned`).
  - Pinning the index takes one row, with its pool's fee and tick spacing.
- **The agreement check counts the buy:** `amount` + `buy.amountIn` =
  `allocUsdMicros`. `amount` may be `0` only when a buy covers the whole save.
- **A buy passes only if every one of these holds.** Any failure is a refusal:
  - the signed rule has a stocks share (a buy offered without one is the API
    granting more than was signed);
  - it buys the pinned index, through the pinned router, with `value` 0;
  - `amountIn` agrees with the save;
  - the minimum out is no more than 1% below `quotedOut`;
  - the deadline is in `(now, now + 1200]`;
  - the gas limit is between 1 and 10,000,000;
  - `data` is exactly the 36-word rebuild, with the derived reserve as the
    recipient.
- **The rebuild is plain string concatenation in core** (`encodeIndexBuyCall`).
  That's what the skill's word table describes to an agent. A chains test
  asserts it equals viem's `encodeIndexBuy`, which is what the API sends, in
  both currency orders.
- **Buy first, then call the hub:**
  - after a successful buy, the hub call carries `amount`;
  - with no buy, or a failed one, it carries `allocUsdMicros`;
  - a buy with no receipt is waited on, never resent, and the hub isn't
    called meanwhile. Past the deadline it can't be mined, so the wait is
    bounded.
- **The fallback is quiet; a refusal is spoken.** A simulation that reverts,
  a buy that reverts, or a buy the wallet refuses all mean the whole save
  goes in USDC. The wallet's refusal is reported to the user once.
- **The agent builds the stocks setup itself.** It never lowers an approval's
  amount or shortens its expiration. A new approval lasts a year
  (`STOCKS_APPROVAL_SECONDS` = 31,536,000).
- **The skill confirms every save** with `POST /saves/confirm`, unsigned, as
  [0009](0009-confirm-save-with-index-buy.md) defined.
- **`/summary` returns three buckets:**
  - `savingsUsdMicros`: USDC idle and in the vault, less what waits;
  - `waitingUsdMicros`: capped at the USDC the reserve actually holds;
  - `stocksUsdMicros`: valued only when the NAV is `complete`. Otherwise it's
    absent and `stocks.shares` stands alone, never estimated.
- **A claim of the configured index pays out every share the reserve holds.**
- **The skill states the index fee:** Bankr keeps 40%, and the rest goes to
  the index's creator (STAQ) and its holders.
- **Not taken:**
  - **Re-quoting on the agent** (`eth_call` to the V4Quoter) to check
    `quotedOut`. Bankr's hook refuses any leg outside its oracle bands, and
    whatever is bought lands in the reserve. A second ABI and call on every
    buy isn't worth what it would catch.
  - **Batching the buy and the hub call** into one smart-account operation.
    Not every wallet can do it; sequential calls with a fallback work
    everywhere.
  - **Taking the index address from the API.** That's the API being compared
    with itself.

## Consequences

- **Releasing the index takes, in one change:**
  - the STAQ index row in `SKILL.md`'s pinned table, with its fee and tick
    spacing, plus the "stocks are not available" paragraph removed;
  - the `catalog.json` demo;
  - `STAQ_INDEX_ADDRESS` set.

  Either order is safe:
  - a skill naming the index while the API has none just never sees a buy;
  - an API with the index while the skill has none gets every save back as
    USDC, confirmed as a fallback, so the share waits.
- **The router call, `encodeIndexBuyCall` and `stocks.md`'s word table change
  together.** The cross-check in `indexRouter.test.ts` fails first if
  [0007](0007-index-buy-router-call.md)'s call changes.
- **The tests that pin it:**
  - `buyGate.test.ts`:
    - the bytes against viem's;
    - every one of the 36 words, and a 37th;
    - the wallet as recipient;
    - each refusal;
    - the unpinned-index fallback;
    - the buy-only save;
    - the setup never lowering or shortening an approval.
  - `indexRouter.test.ts`: the rebuild by hand equals viem, in both currency
    orders, and so does the Permit2 call.
  - `bankrIndex.test.ts`: NAV valuation, an incomplete NAV, a zero balance.
  - `summary.route.test.ts`: the buckets, no index, no valuation, waiting
    capped.
  - `reserve/claimIndex.test.ts`: claiming the index.
- **The skill's prose is checked by nothing.** `evals.json` cases 26–37 cover
  the v3 behaviour, but CI doesn't run them.
- **The fee sentence depends on who creates the index.** If the index isn't
  created as STAQ, the creator's part goes elsewhere, and the sentence must
  change.
