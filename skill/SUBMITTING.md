# Submitting STAQ to the Bankr catalog

The publishable skill is `skill/staq/`. Everything in that folder, and nothing
else, is what gets copied into a fork of `BankrBot/skills`.

## Why there are no scripts

Bankr skills are instructions, not programs. The agent already has wallet tools
(`/wallet/transfer`, `/wallet/sign`) and can call an HTTPS API, so a skill's job
is to tell it exactly what to do and what to refuse. The reviewed skills closest
to STAQ, `pantheon-staking` and `grantr`, ship `SKILL.md` plus `references/` and
no scripts at all.

We previously carried TypeScript helpers here. They were removed rather than
shipped: the agent runtime would not have run them, and a second copy of a
security-critical procedure is a copy that drifts out of step with the one the
agent actually follows.

## Before submitting

These must all be true. The first two are blocking.

- [ ] **StaqHub deployed to Base mainnet** and its address written into the
      pinned table in `SKILL.md`, replacing the zero placeholder.
- [ ] **The API is live** at the URL in that table, with `/v1/health` returning
      the same hub address. A pinned address that disagrees with the running
      service is the failure this check exists to catch.
- [ ] A Morpho vault is pinned and verified on chain.
- [ ] The full loop has been run end to end on mainnet with a few dollars:
      enable, trade, save, deposit, check, claim.
- [ ] `agentstaq.xyz` resolves, since `providerUrl` and the catalog entry point at it.
- [ ] The "Not yet live" note in `SKILL.md` has been removed.

## Checks the catalog applies

- `catalog.json` must validate, and its `slug` must equal the folder name
  (`staq`). A folder with an invalid catalog is skipped silently: it simply
  never appears in Discover.
- `install.repoPath` and the install command must both end in the same slug.
- `SKILL.md` frontmatter `name` and `description` are the single source for
  those fields in the catalog. The description is also how the agent decides
  when to load the skill, so it names the trigger phrases deliberately.

## Steps

```bash
# 1. Fork and clone BankrBot/skills, then:
cp -r skill/staq /path/to/skills/staq

# 2. Add the catalog row to that repo's README.md table, alphabetically:
#    | [STAQ](https://agentstaq.xyz) | [staq](staq/) | Automatically save a slice of
#    every buy, sell or send into your own reserve, earning yield on Morpho. |

# 3. Commit, push, open a PR describing what the skill does.
```

## What the PR description should say

Lead with the trust model, because that is the thing a reviewer of a
money-moving skill needs to evaluate first:

- The reserve is a per-user contract whose owner is derived on chain from the
  caller. STAQ holds no key that can withdraw.
- `claim()` takes no recipient argument, so no request, response or prompt can
  redirect a withdrawal.
- Saving is a plain transfer, so it works under Bankr's default security
  settings and does not require arbitrary contract calls to be left enabled.
- The vault allowlist is fixed on chain at deployment; the agent never chooses a
  vault.
- Addresses are pinned in the skill file and an API response that disagrees with
  them causes a refusal, never a redirect.
