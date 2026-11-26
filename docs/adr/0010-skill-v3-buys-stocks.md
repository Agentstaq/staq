# 0010. Skill v3 buys the index with the save, proves its stock balance, and leaves unknown broadcasts unresolved

- **Status:** Accepted
- **Date:** 2026-11-21
- **Applies to:**
  - `skill/staq/SKILL.md`, `skill/staq/references/stocks.md`, `skill/staq/references/quotes.md`, `skill/staq/references/rules.md`, `skill/staq/references/claiming.md`, `skill/staq/evals/evals.json`, and the published copies under `apps/frontend/site/skill/`
  - `packages/core/src/buyGate.ts` (`encodeIndexBuyCall`, `encodePermit2Approve`, `checkIndexBuy`, `meetsIndexNavFloor`, `MAX_INDEX_BUY_NAV_DISCOUNT_BPS`, `planStocksSetup`)
  - `packages/core/src/gate.ts` (`checkSave`, `buildSaveTransfer`, `UntrustedQuote.stocks`, `AcceptedSave`, the three new refusal reasons)
  - `packages/chains/src/indexNavFloor.measure.ts`, which measures how much room the NAV floor leaves
  - `packages/chains/src/bankrIndex.ts` (`readIndexHolding`, `readIndexNav`), `packages/chains/src/addresses.ts` (`BANKR_INDEX.lens`), `packages/chains/src/index.ts` (`indexHolding`, `indexNav`)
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
- **A deadline does not settle an earlier broadcast.** A receipt can remain
  unavailable after the router's deadline even when the transaction succeeded
  before it. Allocating the full save in that state would spend the stock part
  and the whole USDC save.
- **Agents never called confirm.** Until now the skill didn't mention it, so
  `/summary`'s `lifetimeSavedUsdMicros` stayed 0 in production. The ledger
  releases a share that wasn't bought only on a confirmation.
- **IndexLens** (`0x0E19BDeB4EF2443413926b9Daa72E484f63BB72b`):
  - `navUsdE18(vault)` returns `(nav, circulating, navPerShareE18, complete)`.
  - `navPerShareE18` is the USD value of one base unit of shares, times
    1e18. MAG7 read `1903056762369517593`, with `complete` true, on
    2026-11-21.
  - Its source says `navUsdE18` never reverts.
- **What a buy costs against the NAV,** on a fork of Base on 2026-11-21: $5
  of MAG7 bought shares worth $4.97 at the index's own NAV, and $4.91 on a
  later block, 0.6% and 1.8% under.
- **`quotedOut` and `minAmountOut` both come from STAQ.** The 1% check bounds
  one by the other, so on its own it bounds nothing an API could get wrong.
- **Permit2 keeps an expired approval's amount.** `allowance()` still reports
  it, but `transferFrom` refuses once the expiration has passed.
- **The claim endpoint only knew the configured assets,** so a claim of the
  index answered "nothing to claim". `StaqReserveV2.claim` pays out any ERC-20.

## Decision

- **The skill pins the Universal Router, Permit2 and the Bankr index hook.**
  - The index itself is not pinned: it is whichever index passes the on-chain
    check in [0013](0013-staq-index-checked-on-chain.md), which replaced the
    "not set yet" row. When the check can't be read, nothing is bought and
    all of S goes through the hub (`checkIndexBuy` returns `index_unreadable`).
- **The agreement check counts the buy:** `amount` + `buy.amountIn` =
  `allocUsdMicros`. `amount` may be `0` only when a buy covers the whole save.
- **The stock amount is independently authorised.** For a save `S`, the agent
  computes `share = S × signedStocksBps ÷ 10000` and reconstructs carry from
  its durable, reconciled save records. `shareOfSave`, `waitingBefore` and
  `waitingAfter` from the quote must respectively equal `share`, the durable
  carry, and `carry + share − buy.amountIn`; the buy may be no more than
  `carry + share`. API carry is never permission to buy more.
- **A buy passes only if every one of these holds.** Any failure is a refusal:
  - the signed rule has a stocks share (a buy offered without one is the API
    granting more than was signed);
  - it buys an index that passes the STAQ index check, through the pinned
    router, with `value` 0;
  - `amountIn` agrees with the save;
  - the minimum out is no more than 1% below `quotedOut`;
  - the deadline is in `(now, now + 1200]`;
  - the gas limit is between 1 and 10,000,000;
  - `data` is exactly the 36-word rebuild, with the derived reserve as the
    recipient.
- **Then one check bounds the price independently of STAQ,** and it isn't a
  refusal. The agent reads the NAV from the pinned IndexLens and buys only if
  it's `complete` and `minAmountOut`, valued at it, is worth at least 95% of
  `amountIn` (`MAX_INDEX_BUY_NAV_DISCOUNT_BPS` = 500, `meetsIndexNavFloor`).
  - Otherwise the whole save goes to the hub, quietly (`nav_unavailable`,
    `below_nav_floor`). The NAV moves with the market, so missing the floor
    isn't proof the API misbehaved.
  - The API checks the same floor before it offers a buy
    ([0008](0008-save-quote-buys-index.md)), so the fallback should be rare.
  - 95% leaves room for the measured 1.8%, the 1% slippage allowance and an
    index fee of up to 1%, and little else.
  - It runs after every refusal check, so a buy the API got wrong is refused
    whatever the NAV says.
- **A save's own check refuses a buy the rule never asked for.** `checkSave`
  refuses `buy_not_in_rule` too, not only `checkIndexBuy`, and
  `buildSaveTransfer` refuses a transfer of 0. Each is safe on its own.
- **A buy offered while there is no STAQ index** is refused when the signed
  rule has no stocks share, which is what an agent signs while
  `GET /v1/stocks` says `{"index": null}`. `checkIndexBuy` checks the rule
  first, and the prose says the same.
- **The agent builds every rule line itself,** from its signed copy in
  `/.staq/rule.json` plus the user's change.
  - Only `Nonce` and `Issued` come from the nonce's template.
  - The rest of the template is a cross-check. A mismatch means the rule
    changed elsewhere, and is settled by the narrow-never-widen check before
    anything is signed.
  - Signing the template's lines as they came would let the API widen the
    rate, the types or the stocks share.
- **The rebuild is plain string concatenation in core** (`encodeIndexBuyCall`).
  That's what the skill's word table describes to an agent. A chains test
  asserts it equals viem's `encodeIndexBuy`, which is what the API sends, in
  both currency orders.
- **Buy first, then call the hub:**
  - after a successful buy, the hub call carries `amount`;
  - with no buy, or a failed one, it carries `allocUsdMicros`;
  - before broadcasting, the agent writes the checked split, share, carry and
    buy details to the source transaction's durable record; after broadcasting
    it records the hash immediately;
  - a buy with no receipt is unknown, never resent, and leaves both the hub
    call and confirmation unsent until the hash is reconciled. Passing the
    deadline is not proof that an earlier broadcast failed.
- **The fallback is quiet; a refusal is spoken.** A simulation that reverts,
  a buy that reverts, or a buy the wallet refuses all mean the whole save
  goes in USDC. The wallet's refusal is reported to the user once.
- **The agent builds the stocks setup itself.** It never lowers a live
  approval's amount or shortens its expiration. A new approval lasts a year
  (`STOCKS_APPROVAL_SECONDS` = 31,536,000).
  - Step B approves exactly the budget. It runs only when a live approval is
    below the budget, or when the approval has expired.
  - An expired approval is worth nothing. Renewing it at its old amount,
    often unlimited, would be a fresh grant beyond what the user agreed.
- **The skill confirms every save** with `POST /saves/confirm`, unsigned, as
  [0009](0009-confirm-save-with-index-buy.md) defined. It sends `buyTxHash`
  only for a buy whose receipt succeeded.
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
    `quotedOut`. The NAV floor already bounds the price independently, with
    one read of four words and no swap ABI.
  - **A tighter NAV floor.** Prices measured 1.8% apart on one day, and a
    floor the API's own quotes miss would only send saves back to USDC.
  - **Refusing below the floor.** The NAV is market data, not the API's
    word, so a miss is a fallback, not a sign of a bad API.
  - **Batching the buy and the hub call** into one smart-account operation.
    Not every wallet can do it; sequential calls with a fallback work
    everywhere.
  - **Taking the index address from the API.** That's the API being compared
    with itself. [0013](0013-staq-index-checked-on-chain.md) takes it from the
    API but proves on chain that STAQ's wallet launched it, which is not.

## Consequences

- **Releasing the index takes no skill release**
  ([0013](0013-staq-index-checked-on-chain.md)):
  - `STAQ_INDEX_ADDRESS` and `STAQ_INDEX_SALT` set, from
    `staqIndexLaunch.read.ts`;
  - the `catalog.json` demo;
  - the NAV floor measured on the STAQ index with `indexNavFloor.measure.ts`,
    over a few days that include the US market's open and close. Set the
    floor about 1.5 points under the lowest minimum it reports; keep 95% if
    that stays at 96.5% or more. The number lives in
    `MAX_INDEX_BUY_NAV_DISCOUNT_BPS` and in the skill's text (95%, `9500`),
    which change together. Loosening it takes a skill release; tightening it
    on the API alone is safe at any time.

- **The router call, `encodeIndexBuyCall` and `stocks.md`'s word table change
  together.** The cross-check in `indexRouter.test.ts` fails first if
  [0007](0007-index-buy-router-call.md)'s call changes.
- **The tests that pin it:**
  - `buyGate.test.ts`:
    - the bytes against viem's;
    - every one of the 36 words, and a 37th;
    - the wallet as recipient;
    - a buy above the signed share and a fabricated carry-forward;
    - each refusal;
    - the unreadable-index fallback;
    - the buy-only save;
    - the setup never lowering or shortening a live approval, and renewing
      an expired one, unlimited included, at the budget;
    - the NAV floor at its exact boundary, an unreadable or incomplete NAV,
      and refusals coming before it.
  - `gate.test.ts`: a buy under a rule with no stocks share, a buy above the
    signed share, a fabricated carry-forward, and a transfer of 0 refused by
    `checkSave` or `buildSaveTransfer`.
  - `indexRouter.test.ts`: the rebuild by hand equals viem, in both currency
    orders, and so does the Permit2 call.
  - `bankrIndex.test.ts`: NAV valuation, an incomplete NAV, a zero balance,
    and `readIndexNav` itself.
  - `summary.route.test.ts`: the buckets, no index, no valuation, waiting
    capped.
  - `reserve/claimIndex.test.ts`: claiming the index.
- **The skill's prose is checked by nothing.** `evals.json` cases 26–55 cover
  the v3 behaviour, but CI doesn't run them.
- **`indexNavFloor.measure.ts` only reads.** It quotes several buy sizes
  through Bankr's quoter and values each minimum out at the index's NAV. It
  isn't run in CI. On mainnet at 14:15 UTC on 2026-11-21, MAG7 (fee 0.5%)
  quoted 99.39% of the spend at NAV for $5 to $500 alike. That puts the
  minimum at 98.40%, 3.4 points above the floor.
- **The fee sentence depends on who creates the index.** If the index isn't
  created as STAQ, the creator's part goes elsewhere, and the sentence must
  change.
