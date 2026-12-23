# 0022. Missed saves are caught up within a day, and the skill's everyday file stays short

- **Status:** Accepted
- **Date:** 2026-12-23
- **Applies to:**
  - `skill/staq/SKILL.md`, `skill/staq/references/`, `skill/staq/evals/evals.json`, and their copies in `apps/frontend/site/skill/` and `apps/frontend/site/agents/`, and the install line in `README.md`
  - `apps/api/src/engine/history.ts`, `apps/api/src/engine/pending.ts`, `GET /v1/wallets/:addr/pending` in `apps/api/src/app.ts`
  - `apps/api/src/db/repos.ts` (`claimSave`, `settledSources`, `CLAIM_IN_FLIGHT_SECONDS`), `apps/api/src/engine/retryable.ts` (`SKIPS_LISTED_AGAIN`)
  - `apps/api/src/auth/verify.ts` (`SAVE_CLAIM_CLOCK_TOLERANCE_MS`), `apps/api/src/auth/saveMessage.ts`
  - `apps/api/src/http/rateLimit.ts`, `apps/api/src/config.ts` (`RATE_LIMIT_PER_IP_PER_MINUTE`)

## Context

- Over about 23 days, 25 of 32 trades that should have saved did not, and STAQ
  had no quote for any of them. The agent ends the turn with the swap's own
  answer, and the save never starts.
- Skill v3 forbade ever saving for an earlier trade, so each miss was final. Its
  main file was 1,271 lines, all in context at the end of a swap.
- The trade finder assumed 2-second blocks. Base makes one every 0.2 seconds, so
  a 3-hour search covered about 18 minutes.
- A run that claimed a save and died kept the claim for good.
- Bankr's users can share an IP address, and the limit was 60 requests a minute
  per IP.

## Decision

- **The agent asks `/pending` after every save and whenever STAQ comes up.** It
  lists trades from the last 24 hours, since the rule in force was signed, that
  the hub has not saved (`refUsed`). Each gets its own claim, `ref` and hub call.
- **A caught-up trade is checked from its own receipt,** because the agent may
  not remember it, and it never buys stocks, because the price is out of date.
- **Users set up before v4 are asked first.** They were told missed saves are
  never collected.
- **The finder measures Base's pace** from two block timestamps instead of
  assuming one. It reads newest first and returns what it has if older blocks are
  gone.
- **One lookup makes at most 60 range reads, two log queries each.** When a node
  refuses a range, the finder steps down from 50,000 blocks to 10,000, 2,000,
  1,000 and 500. A busy node or a timeout doesn't shrink the range, because a
  smaller one wouldn't help. Without a cap, a node allowing 500 blocks took 1,750
  queries for a day.
- **Trades the wallet sent fill the 15 places before incoming transfers.** A
  transfer that isn't the wallet's own is settled once it has been seen, and so is
  a trade another wallet saved from. Otherwise anyone could hide a wallet's missed
  trades by sending it 15 tiny amounts.
- **An unconfirmed claim opens again after 10 minutes,** except one whose quote
  carries a stocks buy: nothing on chain stops a second buy, while the hub
  refuses a second `ref`.
- **A save claim's time may be a day off either way,** and its wallet may be in
  any letter case. The source transaction makes it single-use, so its age proves
  nothing. Rule, claim and yield messages keep the 5-minute limit.
- **Rate limits are per wallet and IP (60 a minute), under a ceiling per IP
  (600).** The key includes the IP so that a stranger can't use up a wallet's
  limit by naming it.
- **The site and README install the skill from this repo's own folder,**
  `skill/staq` on `master`, not from Bankr's catalog. Bankr accepts any public
  GitHub folder and takes its `references/` along, so a merge here is all a release
  needs. The catalog copy is older. Bankr refuses to replace a skill that came from
  another source, so the page tells existing users to remove theirs first.
- **The main skill file holds only the everyday routine,** and everything else is
  a reference. A save takes one STAQ call before the hub call.

## Consequences

- A trade with no USDC, USDT or WETH transfer, such as sending native ETH, is not
  found by the finder. It saves only in the turn it happens.
- A day of history is about 18 log queries per `/pending` call. On a node that
  allows 10,000 blocks a query it still covers the whole day. On one that allows
  2,000, the newest part of the day is searched and older misses are not found.
- The API must be deployed before the skill is published: an older API's finder
  sees about 18 minutes.
- The site holds two copies of the skill, and `/agents` offers one as a download.
  `tools/skill-copies.test.ts` fails when either falls behind.
  `tools/bundle_agents.py` rebuilds the `/agents` one.
- The routine is prose that CI doesn't run. `evals.json` covers it.
- `history.test.ts`, `pending.test.ts`, `saveClaims.test.ts`,
  `saveClaimFreshness.test.ts` and `rateLimit.test.ts` pin the server side.
