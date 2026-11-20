# 0004. The minimum index buy is computed from Bankr's rule, not set by hand

- **Status:** Accepted
- **Date:** 2026-11-20
- **Applies to:**
  - `packages/core/src/indexBuy.ts` (`minimumIndexBuy`, `indexBuyValueE18`, `indexMinimumValueE18`) and its tests
  - `packages/chains/src/bankrIndex.ts` (`readIndexBuyTerms`), `BaseAdapter.indexBuyTerms`, `BANKR_INDEX` in `packages/chains/src/addresses.ts`, and its tests

## Context

Bankr's IndexHook refuses a buy that mints too little value. It reverts with
`BuyTooSmall` (selector `0xf6cdef70`). Bankr's source (IndexHook
`0x2Fd0ba044Faa96A9d1B0f010C0Dac3F696aA2888`, read from Sourcify on 2026-11-20)
gives the rule.

**The floor**
- It is `max(MIN_BUY_USD_E18, active tokens × MIN_LEG_USD_E18)`: $1, or $0.25
  per active token, whichever is larger (`IndexHook.sol`, `IndexConstants.sol`).

**What is measured against it**
- The value of the spend **after the fee**: `fee = spend × (bankr + creator pips) / 1e6`
  (`FeeMath.onBuy`).
- The holders' share is not taken from the spend. The legs spend all of the net
  amount, and the vault mints fewer shares, escrowing the rest for holders.
- That net amount is valued at Bankr's own USDC price
  (`PriceModule.price(USDC)`, PriceModule
  `0xb9E0157850D5646A6D317681e3b9f1AA415aE17f`), not at exactly $1.

**What follows**
- The minimum differs per index, with its fee and token count, and moves with
  Bankr's USDC price.
- An index's first mint has its own $1 floor (`MIN_FIRST_MINT_USD_E18`). Only
  Bankr's factory can make that mint (`FirstMintOnlyByFactory`), so no STAQ buy
  ever meets it.

## Decision

- **Compute the minimum** from three live values: the index's fee rates
  (`IndexHook.feeRatesOf`), its active token count, and `PriceModule.price(USDC)`.
- `minimumIndexBuy` solves it in closed form: the smallest spend whose value
  after the fee reaches the floor.
- `readIndexBuyTerms` reads the three values in one go:
  - `components()` on the index's vault, for the active token count;
  - `IndexHook.feeRatesOf(vault)`, for the fee;
  - `PriceModule.price(USDC)`, for the price.
- If any read fails, it gives no terms (`unpriceable`). That includes an
  address that isn't a Bankr index, or one with no active components.
- **Not taken: a fixed threshold.** $1.01 is too low for any basket over four
  tokens (B12 needs $3.01), and any fixed number goes wrong when the fee or the
  price moves.
- **A free quote before every buy stays the final word.** Paused buys, stale
  prices, a component's status and pass-only indexes all refuse buys the
  minimum cannot see.

Measured on Base on 2026-11-20, with Bankr's USDC price at `999848230000000000`.
A quote at each minimum was accepted, and one base unit less was refused with
`BuyTooSmall`:

| Index | Active tokens | Fee pips (Bankr / creator / holders) | Minimum spend (USDC base units) |
|---|---|---|---|
| BNKRMAX | 4 | 1000 / 450 / 1050 | 1,001,604 |
| SPACE | 4 | 2000 / 1950 / 1050 | 1,004,118 |
| HEAT | 2 | 4000 / 3000 / 3000 | 1,007,202 |
| BSTACK | 5 | 2000 / 1500 / 1500 | 1,254,581 |
| MAG7 | 7 | 2000 / 2400 / 600 | 1,758,001 |
| B12 | 12 | 2000 / 450 / 2550 | 3,007,825 |

The active token count is `components().length` on the index's vault, read on
2026-11-20. It is the list Bankr's check counts: `openMint` takes `_active`, and
`components()` returns `_active`. For four tokens or fewer the floor is $1
whatever the count, so the quotes alone could not tell 2 from 4. Only the direct
read can.

## Consequences

- `indexBuy.test.ts` pins:
  - the six measured minimums;
  - the floor, and that one unit less falls short;
  - that the holders' share doesn't count;
  - the direction the USDC price pushes the minimum;
  - that there is no minimum without a price.
- Read live on 2026-11-20, the six indexes' terms gave exactly the measured
  minimums.
- The tests are fixtures. If Bankr changes its constants or fee math, they still
  pass, and only a fresh measurement catches the change. Measure again when the
  IndexHook changes: quote at the predicted minimum and one unit below it.
