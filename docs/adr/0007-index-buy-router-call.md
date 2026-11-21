# 0007. An index buy is one Universal Router call that pays from the wallet through Permit2 and delivers into the reserve

- **Status:** Accepted
- **Date:** 2026-11-21
- **Applies to:**
  - `packages/chains/src/indexRouter.ts` (`readIndexBuyPool`, `quoteIndexBuy`, `encodeIndexBuy`, `minimumIndexOut`, `readBuyAllowance`, `allowanceCovers`, `describeBuyRefusal`) and its tests
  - `packages/chains/src/indexBuy.fork.ts`
  - `UNISWAP_V4` in `packages/chains/src/addresses.ts`

## Context

The spec (§3.2) buys the STAQ index with:

- one Universal Router call, command `V4_SWAP`;
- then `SETTLE` (USDC via Permit2) → `SWAP_EXACT_IN_SINGLE` → `TAKE` to the
  user's reserve.

Read from the router's verified source on Base
(`0x6fF5693b99212Da76ad316178A184AB56D299b43`, Sourcify, 2026-11-20):

- **`V4_SWAP` is `0x10`.** Its input is `abi.encode(bytes actions, bytes[] params)`.
- **Action codes:**
  - `SETTLE` (`0x0b`) takes `(currency, amount, payerIsUser)`;
  - `SWAP_EXACT_IN_SINGLE` (`0x06`) takes `abi.encode(ExactInputSingleParams)`,
    a single tuple behind a 32-byte offset;
  - `TAKE` (`0x0e`) takes `(currency, recipient, amount)`, where an amount of 0
    means everything owed.
- **Paying:** with `payerIsUser`, the router pays the PoolManager with
  `permit2.transferFrom(wallet, …)`. A wallet can only buy if it has approved
  USDC to Permit2 *and* given the router a Permit2 allowance that hasn't
  expired.

From Bankr's IndexHook:

- **`poolsOf(vault)` returns `(stableKey, wethKey)`.** The index token is the
  vault address, and USDC can sit on either side of the stable pool: MAG7 has
  it second, BNKRMAX and B12 first.
- **The hook refuses exact-output swaps** (`ExactOutputNotSupported`).
- **Its refusals come back nested.** The quoter wraps the PoolManager's
  `WrappedError(hook, …)`, which wraps the hook's own error.

## Decision

- **The pool** is the hook's `stableKey`. It is used only if it pairs USDC with
  this index and its hook is Bankr's; anything else is `unpriceable`.
  `zeroForOne` is whether USDC is `currency0`.
- **The call** is `execute(0x10, [abi.encode(0x0b060e, params)], deadline)`:
  - `SETTLE` the exact spend in USDC, paid by the user;
  - `SWAP_EXACT_IN_SINGLE` with empty hook data;
  - `TAKE` everything owed in the index, to the reserve.
  - This is the spec's order. Nothing is ever taken to the wallet, so a buy
    can't leave the index in a place only the agent controls.
- **Before every buy, a free quote** from the V4Quoter
  (`0x0d5e0F971ED27FBfF6c2837bf31316121532048D`). Paused buys, stale prices, a
  blocked component, a pass-only index and a too-small spend all show up here,
  at no cost.
  - **A refusal is named.** The revert bytes are scanned at every offset for a
    known Bankr error, and the first one is decoded. Live examples:
    - on 2026-11-21, COMPUTE and AI12 were refused with
      `ComponentStatus(<SNDKc>, MULTIPLIER_UNACKED)`;
    - a $0.001 spend is refused with `BuyTooSmall()`.
  - An unknown error is reported by its selector.
  - The revert data is found by walking the error's `cause` chain, not with
    `instanceof`: the repo has two viem versions, and an error from the other
    copy fails `instanceof`.
- **The minimum out is the quote less 1%** (`INDEX_BUY_SLIPPAGE_BPS = 100`). On
  the fork, delivery matched the quote to within a few billionths.
- **The gas limit is twice the quoter's gas estimate**
  (`INDEX_BUY_GAS_HEADROOM = 2`). Measured on a fork of Base on 2026-11-21:

  | Index | Stocks | Quoter estimate | Used |
  |---|---|---|---|
  | BNKRMAX | 4 | 1,505,335 | 1,567,356 |
  | MAG7 | 7 | 3,758,628 | 3,703,120–3,882,169 |
  | B12 | 12 | 3,914,110 | 3,998,404–4,076,582 |

  - Use varies run to run, and both the quoter's estimate and the node's
    `eth_estimateGas` sit within about 5% of it.
  - One MAG7 buy sent with the node's estimate ran out at 3,486,218 and
    reverted.
  - Unused gas isn't charged, so the headroom costs nothing. At 0.006 gwei, a
    4M-gas buy is about 0.000024 ETH.
- **The wallet's allowances are read before offering a buy:**
  - `USDC.allowance(wallet, Permit2)`;
  - `Permit2.allowance(wallet, USDC, router)`.
  - Both must cover the spend, and Permit2's must not have expired.
- **Not taken:**
  - **`TAKE_ALL` and `SETTLE_ALL`:** `TAKE_ALL` pays `msg.sender`, which is
    the wallet.
  - **A Permit2 signature per buy (`PERMIT2_PERMIT`):** it's one more typed
    signature from the agent on every save.
  - **Aerodrome:** it can't mint the index.

## Consequences

- **`indexRouter.test.ts` pins:**
  - the pool choice in both currency orders, and refusing a foreign pool or
    hook;
  - the quoter's arguments;
  - both real revert payloads captured on 2026-11-21;
  - the full decoded layout of the call;
  - the 1% minimum;
  - the gas headroom against the measured table;
  - both allowances and their expiry.
- **`indexBuy.fork.ts` is not run in CI.** It needs
  `anvil --fork-url https://mainnet.base.org --chain-id 8453 --port 8547`.
  It resets the fork, funds anvil account #2 through USDC's balance slot 9,
  makes the two approvals, buys `argv[2]` (default MAG7) into a reserve
  address within the quote's gas limit, and checks:
  - the exact spend;
  - delivery into the reserve and none into the wallet;
  - that the loop guard returns `staq_tx`.
  - It passed for MAG7 and B12 on 2026-11-21.
  - **It moves each block one second past the last.** Bankr's pushed prices
    are frozen at the fork, and anvil's wall clock makes them stale within
    minutes (`PriceStale`).
- **Run the fork check again** whenever Bankr's hook, the router or the
  quoter changes.
- **It doesn't prove** that Bankr's agent wallet will send this call. Its
  transaction scanner is a separate test the user runs (spec §7).
