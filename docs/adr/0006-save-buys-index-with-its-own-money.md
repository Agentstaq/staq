# 0006. A save buys the index with its own money, and a stocks share too small to buy waits for a later save

- **Status:** Accepted
- **Date:** 2026-11-20
- **Applies to:** `packages/core/src/saveSplit.ts` (`splitSave`) and its tests

## Context

A signed rule can send part of each save to the STAQ index
(`Split: morpho=5000,stocks=5000`, [0005](0005-rule-v2-split.md)). Bankr
refuses a buy below a minimum: the larger of $1 or $0.25 per stock, after the
fee ([0004](0004-minimum-index-buy.md)). That is about $2.76 for the planned
11-stock index at 50 bps. At a 10% rate, most trades make a stocks share far
below it.

The spec handled small shares with a "conversion run":

- park the share as USDC;
- later, redeem it out of Morpho and claim it out of the reserve;
- then buy the index into the reserve.

That needs the user's wallet to sign a claim out of its own reserve, which is a
contract call Bankr's agent wallet allows only in a special mode. It also needs
an operator policy that can withdraw.

On 2026-11-20 the founder chose "buy on the next save" instead, and the user
approved this netting form of it. The same day the user confirmed it for Dec 5,
with no conversion run; one can be added later if users get stuck.

## Decision

Each save of `S` USDC, with `W` already waiting for stocks:

1. **This save's stocks share** is `s = S × stocksBps / 10000`. What's owed to
   stocks is `W + s`.
2. **The buy** is `X = min(W + s, S)`. It is paid with this save's own money
   only, because nothing is ever taken back out of the reserve.
   - If what would be left, `S − X`, is under a cent, the buy takes all of `S`.
     That avoids a second transaction for dust.
3. **The buy goes ahead only if** `X` reaches the minimum and a buy is possible
   right now.
   - The caller passes the minimum only when it is; with no minimum,
     nothing is bought.
   - In that case all of `S` is allocated as USDC, and `W + s` waits.
4. **Otherwise,** `X` buys the index into the reserve and `S − X` is allocated
   as USDC. What waits afterwards is `W + s − X`, never below zero.
   - The USDC that was waiting is already in the reserve. It simply counts as
     savings from then on.
5. **A rule with no stocks share buys nothing,** and an earlier waiting amount
   is left as it was. A user who switches to all Morpho stops buying stocks.
   If they switch back, the old amount resumes.

**The accepted limitation:** a save smaller than the minimum can never buy,
however much is waiting, because it can only spend itself. A user whose every
save is under about $2.76 builds up USDC waiting for stocks. It still earns in
Morpho, and the first save big enough catches it up.

**Not taken:**
- **The conversion run** (above).
- **Buying from the reserve's waiting USDC:** that is the conversion run by
  another name.
- **A fixed buy threshold:** see 0004.

## Consequences

- `saveSplit.test.ts` pins:
  - the small-save, catch-up and large-save cases from the founder's example;
  - the "never spends more than itself" and "below the minimum never buys"
    limits;
  - no buy when none is possible;
  - an all-Morpho rule freezing what waits;
  - the dust fold;
  - a sweep of about 2,000 combinations where buy plus allocate always equals
    the save, and nothing is bought below the minimum.
- `splitSave` doesn't know where `W` comes from, or whether a buy is possible.
  The API supplies both. The waiting amount must never overstate what is owed,
  because overstating it would buy more stocks than the user signed for.
