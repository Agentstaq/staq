# 0012. `GET /v1/stocks` says what the STAQ index holds, straight from Bankr's lens, with a price only when every stock is priced

- **Status:** Accepted
- **Date:** 2026-11-21
- **Applies to:**
  - `packages/chains/src/indexComposition.ts` (`readIndexComposition`, `indexLensCompositionAbi`, `STOCK_LIFECYCLES`, `STOCK_STATUSES`), `packages/chains/src/index-composition.fixture.json`, `packages/chains/src/tokenLabel.ts` (`readTokenLabels`) and `tokenLabel.test.ts`, `packages/chains/src/index.ts` (`indexComposition`)
  - `GET /v1/stocks` in `apps/api/src/app.ts` (`STOCKS_VIEW_FRESH_MS`) and `apps/api/src/stocks.route.test.ts`
  - `skill/staq/SKILL.md` (the "What stocks are in it?" row and the endpoints table), `skill/staq/references/stocks.md` ("What the index holds")

## Context

- **The spec's API scope lists `GET /stocks`** next to `POST /stocks/convert`
  ([0011](0011-redeem-index-into-stocks.md)): "what's in it?" before a user
  agrees to stocks, and after.
- **`IndexLens.composition(vault)`** (Bankr's source, read 2026-11-21):
  - returns one `ComponentView` per stock, ACTIVE then LEGACY, with:
    - `token`, `lifecycle`, `held`, `claims`;
    - `targetBps` and the current `weightBps`;
    - `priceOk`, `priceUsdE18`, `mode`, `observedAt`, and `valueUsdE18`;
    - an `AssetStatus` (`OK`, `DISABLED`, `TRANSFER_PAUSED`,
      `HOLDER_BLOCKED`, `ORACLE_PAUSED`, `MULTIPLIER_PENDING`,
      `MULTIPLIER_UNACKED`), and two venue words;
  - never reverts: an unpriced stock has `priceOk` false and a value of 0;
  - returns an empty list for an address that isn't a Bankr index.
- **On mainnet at block 60403372,** MAG7's composition decoded as seven
  ACTIVE stocks, all priced, with weights adding up to 9,997 bps. The raw
  answer is `index-composition.fixture.json`.
- **One request is three RPC calls:** the composition, the NAV, and one
  multicall for every token's symbol and decimals. The endpoint is public,
  like every `/v1/*` route, behind the same rate limit.
- **Reading each label as its own call failed on 2026-11-21.** Against the
  public Base RPC, 14 separate label reads dropped four of MAG7's labels. The
  same read as one multicall returned all seven, in 1.6 s.

## Decision

- **The answer is the lens's view, labelled:**
  - each stock's `token`, `symbol`, `decimals`, `lifecycle`, `status`,
    `held`, `weightBps`, `targetBps`;
  - `valueUsdMicros` only when the lens priced that stock;
  - `complete`, and `sharePriceUsdMicros` (`navPerShareE18 / 1e12`, the
    price of one whole share) only when the NAV is `complete`. With it
    missing, the skill gives no price, never an estimate, as `/summary`
    already does ([0010](0010-skill-v3-buys-stocks.md)).
- **Enums become lowercase names.** A number the lens adds later becomes
  `"unknown"` rather than failing the request.
- **With no index configured** the answer is `{"index": null}`, and the
  chain isn't asked.
- **A failed read is `503 stocks_unavailable`,** with the reason in `detail`.
- **A good answer is kept for 30 seconds** (`STOCKS_VIEW_FRESH_MS`), per API
  instance, so a burst of requests costs one round of reads. A failure isn't
  kept.
- **The skill uses the answer only if its `index` passes the STAQ index
  check** ([0013](0013-staq-index-checked-on-chain.md)). The API runs the same
  check first, and answers `503 stocks_unavailable`, with the reason, for an
  index that fails. Labels are data, like every token name.
- **Token labels are one multicall** (`readTokenLabels`), shared with the
  redeem preview. A label that fails is left out, and so are all of them if
  the multicall fails; the stocks are still answered.
- **Not taken:**
  - **Each stock's price.** `priceUsdE18` is the underlying share's price,
    before the token's multiplier, so a raw number would mislead. The value
    held says the same thing correctly.
  - **A list of every Bankr index.** STAQ has one index; the endpoint is
    about it.

## Consequences

- **The tests that pin it:**
  - `indexComposition.test.ts`:
    - the real MAG7 answer decoding against the ABI;
    - labels, weights and value;
    - an unpriced, paused or leaving stock;
    - an incomplete or unreadable NAV giving no share price;
    - an unknown address and a failed read.
  - `tokenLabel.test.ts`: one multicall in order, a failed read dropping
    only its label, a failed multicall dropping them all.
  - `stocks.route.test.ts`:
    - the response shape;
    - no index;
    - a repeated request served without a second read;
    - a failure answered `503` and not kept.
- **If Bankr changes `ComponentView`,** the fixture test fails first. Record
  the new answer, and update the struct with it.
- **Nothing shows until `STAQ_INDEX_ADDRESS` is set.** The endpoint goes live
  when it is, with no skill release ([0013](0013-staq-index-checked-on-chain.md)).
