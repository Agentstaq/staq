# 0013. The STAQ index is the Bankr index STAQ's wallet launched, proven on chain once rather than pinned

- **Status:** Accepted
- **Date:** 2026-11-21
- **Applies to:**
  - `packages/core/src/buyGate.ts` (`checkStaqIndex`, `IndexReading`, `IndexPoolKey`, `IndexPool`, `StaqIndexAnchors`, `BuyRoute`, `checkIndexBuy`'s `indexReading` and `index_unreadable`), `packages/core/src/gate.ts` (`not_staq_index`, `UntrustedIndexBuy.indexSalt`), `packages/core/src/redeemGate.ts` (`staqIndex`)
  - `packages/chains/src/staqIndex.ts` (`readIndexReading`, `readStaqIndexPool`, `STAQ_INDEX_ANCHORS`), `packages/chains/src/indexLaunch.ts` (`readIndexLaunch`, `launchSaltsIn`), `packages/chains/src/staqIndexLaunch.read.ts`, `packages/chains/src/staqIndex.fork.ts`, `packages/chains/src/staq-index-check.fixture.json`, `packages/chains/src/index-launch.fixture.json`, `packages/chains/src/addresses.ts` (`BANKR_INDEX.factory`, `STAQ_INDEX_LAUNCHER`), `packages/chains/src/index.ts` (`staqIndexPool`)
  - `apps/api/src/config.ts` (`STAQ_INDEX_SALT`), `apps/api/src/engine/stocks.ts` (`IndexChain.staqIndexPool`, `IndexBuying.salt`, `IndexBuyDecision.indexSalt`), `apps/api/src/app.ts` (`/v1/health`'s `stocks`, `/v1/stocks`), `apps/api/src/server.ts` (`staq_index_check_failed`)
  - `skill/staq/SKILL.md` (the pinned table, `/.staq/index.json`), `skill/staq/references/refusals.md` (the stocks-buy cases), `skill/staq/references/stocks.md` ("Checking the STAQ index"), `skill/staq/references/claiming.md`, `skill/staq/evals/evals.json`

## Context

- [0010](0010-skill-v3-buys-stocks.md) pinned the STAQ index in the skill, as
  a "not set yet" row. Stocks would then go live only when Bankr merged a
  second skill release. STAQ wants one skill release now, and stocks to switch
  on from the API's settings.
- Taking the address from the API alone is the API compared with itself
  ([0010](0010-skill-v3-buys-stocks.md)).
- **Where an index's fees go proves nothing about who made it.** A creator
  sets `CreateParams.feeRecipient` to any address, and a recipient can hand its
  fees on with `FeeSplitter.setCreatorRecipient`. `staqIndex.fork.ts` hands
  MAG7's fees to STAQ's wallet in one transaction. An earlier draft of this
  decision checked the fee recipient, and MAG7 passed it after that handover.
- **Who launched an index is proven by its address.** Bankr's IndexFactory
  (`0x49a3A6D33110425099A9f070d22f576f592b46eB`, verified on Sourcify) clones
  every index with `cloneDeterministic(vaultImplementation, keccak256(abi.encode(block.chainid, msg.sender, salt)))`.
  - `vaultImplementation` is `immutable`.
  - `predictVault(creator, salt)` returns that address.
  - So only `msg.sender` can put an index at `predictVault(msg.sender, salt)`.
- **Checked on the real chain on 2026-11-21:**
  - For MAG7, B12 and BNKRMAX, `predictVault(the creator in IndexCreated, the salt in the launch calldata)` returns the index itself, and the same salt from STAQ's wallet gives a different address.
  - All three were launched through the ERC-4337 EntryPoint by EIP-7702 wallets delegated to `0xd6cedde84be40893d153be9d467cd6ad37875b28`, and the factory logged the wallet itself as the creator.
  - STAQ's wallet, `0xee478415cc7a4576E6E03150223044127Eb4D6B2`, is the same kind of wallet with the same delegate.
  - Bankr's launches use random salts.
- **The vault doesn't store its creator.** `initialize` gets no creator, and
  `seedHolder` is set only for a seeded launch by a creator who isn't
  allowlisted. The salt is what proves the launch.
- **Nothing about a launch changes afterwards:**
  - `isVault` is never unset;
  - `predictVault` depends only on immutable values;
  - the hook registers an index's pools once, at creation.

## Decision

- **The STAQ index is any address for which all three hold:**
  1. `isVault(index)` is true on Bankr's factory;
  2. `predictVault(STAQ's launch wallet, salt)` returns the index;
  3. the first pool from `poolsOf(index)` trades USDC for the index, in either
     order, through Bankr's hook.

  The buy takes that pool's fee and tick spacing; neither is pinned.
- **The skill pins the factory and STAQ's launch wallet, not the index.** The
  API names the index with its salt: `index` and `salt` from `GET /v1/stocks`,
  `index` and `indexSalt` in a quote's `stocks.buy`.
  - An index that fails is a refusal (`not_staq_index`).
  - A read that can't complete is the quiet fallback (`index_unreadable`), as
    an unreadable NAV is.
  - `{"index": null}` means "stocks aren't available yet, they're coming".
    It isn't an error, and a trade and its save go on as normal.
- **One check per index, for good.** A launch can't be undone, so a pass is
  final.
  - The agent records it in `/.staq/index.json` and doesn't read the chain
    again for that index and salt.
  - The API keeps a pass for the life of the process (`staqIndexPasses`), and
    re-checks only after a restart or a settings change.
  - A failure is never kept: the index may not be launched yet, or the RPC
    may be down.
- **The API runs the same check:**
  - first in the quote, so a failing index costs no other read and the save
    goes through as USDC with `index_unavailable` and the reason;
  - before `GET /v1/stocks`, which answers `503 stocks_unavailable`;
  - on `/v1/health`, as `stocks`, where a failure makes `status` `degraded`;
  - at boot, as a `staq_index_check_failed` log line. **It never stops the
    process:** a wrong index setting must not take saves down.
- **Switching stocks on is two settings, `STAQ_INDEX_ADDRESS` and
  `STAQ_INDEX_SALT`.** `staqIndexLaunch.read.ts <launch tx>` reads both from
  the launch transaction. It confirms them with the factory and runs the
  check, and prints them only if it passes. Without the salt, stocks stay off
  and saves go on.
- **The user hears "launched by STAQ",** never a wallet or fee mechanics. The
  cost disclosure stays: part of the index fee goes to STAQ.
- **Claim, convert and the summary aren't gated.** They move or show tokens
  the user already holds.
- **Not taken:**
  - **The fee recipient as the proof:** anyone can copy it (above).
  - **Pinning the index after launch** ([0010](0010-skill-v3-buys-stocks.md)):
    a second Bankr release.
  - **Pinning a precomputed address now,** `predictVault(STAQ's wallet, a salt
    chosen today)`. The API would need no salt at all. But the founder would
    have to launch with a hand-built `createIndex` call rather than Bankr's
    normal flow, and any mistake, or Bankr closing this factory first, would
    cost a second Bankr release.
  - **A one-time code or "validated" flag from STAQ's API:** the agent can't
    keep a secret, so a hacked API would hand out the code too. The launch
    transaction is the one-time proof, and anyone can check it.

## Consequences

- **The founder must launch the index from STAQ's wallet,**
  `0xee478415cc7a4576E6E03150223044127Eb4D6B2`, itself.
- **What the check doesn't stop:** any index STAQ's wallet launches passes. A
  hacked API could steer buys only into another index launched from that
  wallet, so launch nothing else from it.
- **Changing the launch wallet takes a skill release,** and so does a new
  Bankr factory: an index launched from one passes `isVault` only if the
  pinned factory changes too.
- **The tests that pin it:**
  - `buyGate.test.ts`:
    - an index STAQ didn't launch;
    - a reading made for another launcher;
    - an index the factory doesn't know;
    - a reading about another address;
    - a pool in either currency order and any letter case;
    - the unreadable-index fallback.
  - `staqIndex.test.ts`:
    - MAG7's real answers prove its own launcher made it and STAQ didn't (`staq-index-check.fixture.json`);
    - an index STAQ launched passes;
    - no salt reads nothing;
    - a failed read, and a failed multicall;
    - the adapter keeping a pass for good and asking again after a failure.
  - `indexLaunch.test.ts`: the salt read out of MAG7's real smart-account launch (`index-launch.fixture.json`).
  - `staqIndex.fork.ts`, on a Base fork:
    - MAG7 fails, even after its fees are handed to STAQ's wallet;
    - an index launched from STAQ's wallet passes, at the address `predictVault` gave;
    - the launch reader finds it;
    - a wrong salt fails;
    - a buy through its pool quotes;
    - the agent's rebuild equals the API's call.
  - `stocks.test.ts`: a failing check, and a missing salt, read nothing else, and the save goes through.
  - `stocks.route.test.ts`: `503` for a failing index, the salt in the answer, and health.
  - `config.test.ts`: `STAQ_INDEX_SALT` parsing.
  - Evals 50 to 53.
