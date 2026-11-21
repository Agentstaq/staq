# 0011. Turning the index into its stocks is the wallet's own redeem, with every list empty, so the agent can rebuild all of it

- **Status:** Accepted
- **Date:** 2026-11-21
- **Applies to:**
  - `packages/chains/src/indexRedeem.ts` (`encodeIndexRedeem`, `previewIndexRedeem`, `readRedeemOutcome`; token labels come from one multicall, `readTokenLabels`, [0012](0012-stocks-composition-endpoint.md)), `packages/chains/src/indexRedeem.fork.ts`, `packages/chains/src/index.ts` (`previewIndexRedeem`)
  - `packages/core/src/redeemGate.ts` (`encodeIndexRedeemCall`, `encodeIndexClaimCall`, `checkRedeemInstruction`)
  - `apps/api/src/engine/convert.ts` (`planStocksConvert`), `apps/api/src/app.ts` (`POST /v1/wallets/:addr/stocks/convert`)
  - `skill/staq/SKILL.md` ("Turning stocks into the stocks themselves"), `skill/staq/references/stocks.md`

## Context

- **The spec's demo ends:** "claim → redeem into stocks". A claim of the index
  pays out the index token ([0010](0010-skill-v3-buys-stocks.md)).
- **The reserve can't redeem.** `StaqReserveV2` lets the owner call `claim`,
  and the owner or operator call `investInVault` / `redeemFromVault`. It calls
  nothing else. So the redeem has to come from the wallet, after a claim.
- **Bankr's `IndexVault.redeem(shares, to, listed, minAmountsOut, forfeit)`**
  takes anyone's shares (source read 2026-11-21):
  - It burns the shares and pays each token's pro-rata slice to `to`.
  - `listed` and `minAmountsOut` may both be empty, which skips the per-token
    minimums. If they aren't empty they must match the exit list exactly, or
    the call reverts with `ExitListChanged`.
  - A token in `forfeit` is neither read nor paid: the redeemer's share of it
    stays with the remaining holders.
  - A token that refuses the transfer becomes `claimOf[token][redeemer]`,
    marked `deferred` in `Redeemed`. It's payable later with
    `claim(token, to)`, or by anyone with `claimFor(account, token)`, which
    always pays the account itself.
  - It reverts with `BalanceUnreadable(token)` unless that token is forfeited.
- **IndexLens.previewRedeem(vault, shares)** returns the same tokens and
  amounts, in the same order. A token the index can't read shows as
  `type(uint256).max`. It reverts with the vault's own errors: `Locked`,
  `PoolManagerUnlocked`, `SellExceedsSupply`.
- **Fork of Base, 2026-11-21:** 2.61 MAG7 shares, bought for $5 and held by an
  ordinary wallet, were redeemed:
  - all seven stocks (AAPLc, NVDAc, MSFTc, GOOGLc, AMZNc, METAc, TSLAc)
    arrived, each exactly as previewed;
  - none was deferred, and no shares were left;
  - it used 431,347 gas.

## Decision

- **The redeem is `redeem(shares, wallet, [], [], [])`:** eight words the
  agent rebuilds from the shares it read and its own wallet. It trusts no
  figure from the API, and requires an exact match.
- **No minimums.** The payout is a fixed slice of what the index holds, not a
  price. A minimum would only guard against the basket changing in the same
  block. It would also need figures from the API, and an unreadable token
  would make the redeem impossible.
- **`forfeit` is always empty.** A non-empty one gives part of the user's
  stocks to everyone else, so the skill refuses it.
- **`POST /v1/wallets/:addr/stocks/convert`:**
  - It takes `{"shares"}`, a positive whole number of at most 78 digits,
    which must not exceed what the wallet holds.
  - It answers with the instruction and a preview of each stock's payout,
    with its symbol and decimals read from the chain.
  - It's unauthenticated, like activation: it returns calldata that only the
    wallet can send, and it moves nothing.
  - Skips: `no_index`, `insufficient_balance`, `unpriceable` (Bankr's reason
    in `detail`).
- **The skill reports what arrived from the receipt, not the preview.** A
  deferred stock is described as owed, with the claim that collects it.
- **The loop guard treats the redeem as STAQ's own move**
  ([0003](0003-loop-guard-index-buys.md)).
- **Not taken:**
  - **Per-token minimums from `previewRedeem`,** for the reasons above.
  - **Redeeming from the reserve.** The contract has no such call, and adding
    one means a new reserve implementation.
  - **Letting the API choose the shares.** The agent reads the balance
    itself, so it knows exactly what it's rebuilding.

## Consequences

- **`indexRedeem.fork.ts` is not run in CI.** It needs the same anvil fork as
  `indexBuy.fork.ts` ([0007](0007-index-buy-router-call.md)).
  - It buys the index into a wallet (as a claim would leave it), previews a
    refused redeem and a real one, redeems, and checks each stock against the
    preview and the `Redeemed` event.
  - It also runs the loop guard on both real receipts: the buy into the
    wallet stays the user's trade, and the redeem is `staq_tx`.
  - Run it again when Bankr's vault or lens changes, and for the real STAQ
    basket once it exists.
- **The tests that pin it:**
  - `redeemGate.test.ts`: the bytes against viem's, a stranger as recipient,
    a forfeit, other shares, the wrong contract, value, no checked index.
  - `indexRedeem.test.ts`:
    - the hand-built redeem and claim against viem's;
    - the preview's symbols, an unreadable token and Bankr's named refusals;
    - the real fork receipt reading back as seven stocks paid in full.
  - `convert.route.test.ts`: the API's answer passes `checkRedeemInstruction`,
    along with the skips and request validation.
- **Not verified:**
  - that Bankr's scanner lets a Bankr wallet send this call;
  - that a stock ever defers in practice (none did on the fork).
