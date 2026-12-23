# 0024. A swap carries STAQ's fee and the user's save in one router call

- **Status:** Accepted
- **Date:** 2026-12-23
- **Applies to:**
  - `packages/swap/`
  - `apps/mcp/src/swaps.ts`, `apps/mcp/src/checkedSend.ts`
  - `apps/swap-page/`
  - `deliversToStaq` and `reportsToStaq` in `packages/chains/src/verify.ts`

## Context

- STAQ earned only 10% of interest. A fee on swaps earns from the movement itself.
- Agents forget to save after a trade. A save inside the trade can't be forgotten.
- $DOZEN already pays STAQ 0.3% of every trade, through its own 1% fee.
- $DOZEN trades only while every one of its stocks has a fresh price. Of 33
  half-hourly checks over 21 to 23 December 2026, 14 could buy.
- Uniswap's quote says what a pool pays, not whether that is a fair price.

## Decision

- **One Universal Router call does all of it:** fee to STAQ's Safe, slice to the
  user's reserve, and the rest swapped to the user's wallet. No STAQ contract
  touches the money, and there is no new contract to audit.
- **The fee is 0.5%, always in USDC, and nothing extra on $DOZEN.**
- **Every swap has USDC on one side,** and only pinned tokens are offered. Two
  tokens take two swaps. Free choice of token would let a scam token in.
- **The price is checked against a source other than the pool:** a Chainlink
  feed, a 30 minute pool average for BNKR, or the index's own value for $DOZEN.
  Without a fresh one, or if the quote is over 3% worse, there is no swap.
- **The user's minimum is enforced on chain.** It is 1% under the quote. The
  swap is quoted again at the time of sending, and a price under the agreed
  minimum goes back to the user.
- **$1 to $1,000 a swap, and at most half of it saved.** A percentage over half is
  refused. A fixed dollar amount over half shrinks to half, and the user is told,
  because a stored rule must not stop a small swap.
- **The slice agreed is the slice sent.** The quote passes it on as `savePercent`
  or `saveUsd`, so sending doesn't read the rule again. If the rule can't be read
  and no slice was agreed, nothing is sent.
- **Every STAQ swap can be recognised on chain,** so catch-up never saves from one
  the user chose not to save on. The fee does this. A $DOZEN swap pays none, so
  one that saves nothing makes a zero USDC transfer to the fee Safe instead.
- **Swapping all USDC keeps back 0.000001** when the swap opens the savings account.
- **Approvals are for the exact amount and end after 30 minutes.** A live Permit2
  approval is added to, never lowered or shortened.
- **The web page builds the swap itself,** with the same package, from public
  Base nodes. No STAQ server is in the path, so none can change a transaction.
- **The page checks each step by reading its receipt every second for a minute,**
  ignoring reads that fail. viem's own wait gave up on a transaction that had
  landed. After a minute the user is told it was sent but isn't confirmed.
- **`swap.js` is committed,** because the site is uploaded as it is. Its test
  rebuilds it and compares.
- **The page is held out of the site until it is launched.** It lives in
  `apps/swap-page/release/`, because anything under `apps/frontend/site/` goes
  live on a merge. `publish-page` copies it in with its security headers, and
  `site.test.ts` fails if the published copy differs from this one.
- **The page can withdraw,** so money saved there never needs an agent to get out.
  Each part is tested by itself, so a vault short of cash doesn't hold back the rest.
- **What is sent is what was shown.** The form is read once for a quote and locked
  while a swap is on its way.
- **Once a wallet has sent something, an error reading its status never says to try
  again.** The page keeps asking, then says to check the wallet's activity.
- **Publishing replaces the page's rules** in `_headers` and `_redirects`.
  Cloudflare joins repeated headers, so an old policy left behind would still apply.
- **A wallet that would have to upgrade the account to send calls together** is
  sent them one at a time instead.

## Consequences

- Any change to `packages/swap`, or to a package it uses, needs
  `pnpm --filter @staq/swap-page build`. `site.test.ts` fails until it is run.
- A first swap can take five transactions in a wallet that sends one at a time.
- A sale by a wallet with no savings account and no USDC saves nothing, because
  opening the account needs 0.000001 USDC. The user is told.
- `SWAPS=off` removes the tool from the MCP. The page has no switch: roll the site back.
- `plan.test.ts` pins the limits and the calls. `swap.fork.ts` checks every pool
  token both ways on a fork, to the last unit. `stocks.measure.ts` does the same
  for $DOZEN by simulating on Base, because a fork can't price its stocks.
