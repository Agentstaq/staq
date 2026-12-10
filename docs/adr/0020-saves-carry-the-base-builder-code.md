# 0020. Every hub call the wallet sends carries STAQ's Base Builder Code

- **Status:** Accepted
- **Date:** 2026-12-10
- **Applies to:** `packages/core/src/gate.ts` (`BUILDER_CODE`, `builderCodeSuffix`, `BUILDER_CODE_SUFFIX`, `encodeSave`), `packages/core/src/gate.test.ts`, `apps/api/src/reserve/undeployed.test.ts`, `skill/staq/SKILL.md`, `skill/staq/references/claiming.md`, `skill/staq/evals/evals.json`, `apps/frontend/site/skill/`

## Context

- STAQ is registered on the Base Dashboard as project STAQ with Builder Code
  `bc_znq4w94x`. Base credits a transaction to a project only when its calldata
  ends with that code in ERC-8021 form.
- The hub's `allocate(address,uint256,bytes32)` reads the first 100 bytes and
  ignores anything after them. An `eth_call` on Base from a wallet with a live
  allowance succeeded both with and without the suffix.
- Agents on older copies of the skill (Bankr serves its own copy) compare the
  API's `/activate` step 2 byte for byte with a plain `allocate`. If the API
  added the suffix, those agents would refuse every new setup.

## Decision

- **The wallet appends the suffix to every hub call it sends**: each save, and
  step 2 of the setup. The suffix is fixed:
  `62635f7a6e7134773934780b0080218021802180218021802180218021` (the code's
  bytes, their length, schema `00`, then the ERC-8021 marker).
- **The API's `/activate` step 2 stays a plain `allocate`.** The agent checks it
  exactly as returned and sends it with the suffix, as it already sends its own
  budget in place of step 1's `1`. Old and new skills both keep working.
- The suffix is pinned in the skill and in `@staq/core`, never read from an API
  response. Anything after the `ref` other than exactly the suffix is refused.

## Consequences

- Saves from agents on the updated skill show on the Base Dashboard. Agents on
  an older copy keep saving, untagged, until their copy is updated (Bankr's
  copy lives in BankrBot/skills).
- Each save costs 29 more calldata bytes, a negligible amount of gas on Base.
