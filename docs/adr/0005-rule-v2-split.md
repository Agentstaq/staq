# 0005. The signed rule carries the stocks split as a v2 line, and v1 stays valid as all Morpho

- **Status:** Accepted
- **Date:** 2026-11-20
- **Applies to:**
  - `packages/core/src/rules.ts` (`RuleSplit`, `ALL_MORPHO`, `splitOf`, `validateRule`) and its tests
  - `apps/api/src/auth/message.ts` (`MESSAGE_VERSION`, `MESSAGE_VERSION_V1`, `formatRuleMessage`, `templateRule`, `parseRuleMessage`) and its tests
  - `apps/api/src/db/repos.ts` (`latestRule`, `insertRuleVersion`), `apps/api/src/db/schema.sql` (`rules.stocks_bps`), and `apps/api/src/db/rules.test.ts`

## Context

The STAQ index spec ("STAQ Index: technical build", §6) asks for a new line in
the signed rule:

```
Split: morpho=5000,stocks=5000
```

It comes with a new message version, and the default stays 100% Morpho.

The rule message is what the user's wallet shows them. Whatever they read is
what the service must apply:

- **Wallets have already signed v1 rules.** Those signatures can't be re-signed
  on the user's behalf, so v1 has to keep meaning what it meant: every save
  goes to Morpho.
- **The v1 parser ignored any well-formed line it didn't know.** A v1 message
  carrying `Split: morpho=0,stocks=10000` would have been signed by a user who
  read "all stocks", then applied as all Morpho. A known line in the wrong
  version is as dangerous as an unknown one.

## Decision

- **v2 is the v1 message plus one line,** `Split: morpho=<bps>,stocks=<bps>`,
  between `Types:` and `Nonce:`. It is spelled exactly as the spec writes it:
  - both labels, in that order, lower case, no spaces;
  - plain integers in basis points;
  - the two must add up to exactly 10000.
  - Anything else is refused: `invalid_request` for the spelling,
    `rule_out_of_bounds` for the sum.
- **v1 is still accepted** and parses to `ALL_MORPHO` (`morpho=10000,stocks=0`).
- **The template is always v2,** with the split spelled out, even when it is
  all Morpho. The user sees where their savings go before signing.
  - The template keeps the wallet's current split, as it already keeps the rate
    and types, so changing one field can't reset another.
  - A wallet with no rule gets `morpho=10000,stocks=0`.
- **Both versions now refuse any line they don't define.** v1 defines no
  `Split` line, so a v1 message with one is refused (`unknown field Split`).
- **The database stores only the stocks share** (`rules.stocks_bps`, default 0,
  checked to 0–10000). The Morpho share is 10000 minus it, so the two can never
  disagree. Rules stored before the column existed read as all Morpho.
- **`Rule.split` is optional in the type.** A rule with no split means all
  Morpho (`splitOf`). Parsing and `latestRule` always fill it in, so the API
  always returns it.
- **Not taken:**
  - **Percent strings** (`50%`): basis points match `Rate:` and keep money out
    of floats.
  - **A single stocks number:** the spec names both shares, and a reader
    shouldn't have to subtract to see where the rest goes.
  - **Retiring v1:** it would break every rule already signed.
- **Not decided here:** what a save does with the stocks share. Until the index
  buy is built and `STAQ_INDEX_ADDRESS` is set, every save still goes to Morpho
  in full.

## Consequences

- `message.test.ts` pins:
  - the v2 template's exact `Split:` line;
  - the v2 round trip, for percent and fixed rules;
  - v1 parsing as all Morpho;
  - refusing: a v1 message with a `Split` line, a v2 message without one, a
    duplicated `Split`, each wrong spelling, a sum other than 10000, and an
    unknown line in either version;
  - that the template keeps an existing split.
- `rules.test.ts` (core) pins:
  - the split bounds;
  - the all-Morpho default;
  - that a split changes where a save goes, never how much is saved.
- `db/rules.test.ts` pins (it needs `STAQ_TEST_DATABASE_URL`):
  - the stored round trip;
  - a later rule replacing the split;
  - a pre-split row reading as all Morpho;
  - the database refusing a share above 100%.
- A v3 must keep accepting v1 and v2, unless every stored rule has been
  re-signed.
