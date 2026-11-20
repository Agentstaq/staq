# 0002. Yield goes only to pinned, verified Morpho vaults

- **Status:** Accepted
- **Date:** 2026-11-20. The vault was confirmed on 2026-09-19; this records it.
- **Applies to:**
  - `packages/morpho/src/vaults.ts` (`VAULT_ALLOWLIST`, `VaultSpec.verified`, `vaultForAsset`, `isAllowedVault`)
  - `packages/morpho/src/vaultClient.ts` (`readPosition`, `VaultPosition.liquidAssets`, `VaultReadClient`)
  - `packages/morpho/src/vaults.test.ts`

## Context

A Morpho vault takes custody of the deposit. Its risk comes from its curator,
its collateral and its liquidity, none of which an agent can assess from a chat
message. And a vault can be fully solvent yet unable to pay out right now.

## Decision

**Where the list comes from**
- Vault selection is never an LLM decision and never a user-supplied address.
  The set is pinned in code, per asset (`VAULT_ALLOWLIST`). Everything
  downstream can only choose from it.
- A vault is offered only once `verified: true`, which is set by hand after the
  address has been confirmed on chain. No yield is better than a deposit into an
  address nobody checked. `verifyVault` checks only `asset()`, and nothing calls
  it (#14). The confirmation below was done by hand.

**The one vault: Gauntlet USDC Prime, `0xeE8F4eC5672F09119b96Ab6fB59C27E1b7e44b61`.**
Confirmed on Base mainnet 2026-09-19:
- `asset()` is USDC (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`), and
  `totalAssets()` was about $419M.
- It is MetaMorpho **V1, not V2**: it has `MORPHO()` and
  `supplyQueueLength()`, which V2 does not. That matters twice:
  - V2's `maxWithdraw` always returns zero, which would make every claim refuse
    on the liquidity check.
  - Gate contracts, which can block a contract depositor, are a V2 feature, so
    there are none here.
- The official MetaMorpho factory `0xA9c3D3a366466Fa809d1Ae982Fb2c46E5fC41101`
  returns `isMetaMorpho(vault) = true`, and false for an unrelated address.
- The factory and the vault both report `MORPHO()` as canonical Morpho Blue
  `0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb`, matching Morpho's documented Base
  deployment.
- `maxWithdraw` returns non-zero for real holders, checked against two.
- The address came from Morpho's API rather than a search result, because the
  API carries the factory that proves the vault is not a lookalike.

**The list must agree with the chain**
- The list must agree with the ownerless `StaqVaultRegistry`
  `0x39F1De4af9AE61F690A874a148434BE16a7C4548`. It holds exactly this vault and
  can never hold another.
- The registry is what the contracts enforce; the list is only what the service
  offers. A list naming an address the registry doesn't would promise a deposit
  the contracts refuse.

**What else follows**
- WETH is a supported savings asset with no pinned vault, so yield declines for
  it rather than reach for a vault holding a different asset.
- A position reads `maxWithdraw` alongside the share value. `liquidAssets` can
  be less than `assets`, and the user must never be told their savings are
  instantly available when the vault cannot currently pay them out.
- Reads take only `readContract` (`VaultReadClient`). Taking the full
  `PublicClient` would tie them to one chain's transaction types, and make a
  Base-typed client structurally incompatible for no reason.

## Consequences

- The registry can never hold a second vault, so offering one means new
  contracts, not just an edit to the list.
- `vaults.test.ts` pins:
  - the list to the registry's one vault;
  - the `verified` gate;
  - WETH declining;
  - the wrong chain being refused.
- **Nothing tests the liquidity read, or that the vault is still V1.**
