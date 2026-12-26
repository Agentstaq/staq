# 0019. The API accepts addresses in any letter case, and every refused request says what to fix

- **Status:** Accepted
- **Date:** 2026-12-08
- **Applies to:** `apps/api/src/app.ts` (`addressParam`, `isAnyCaseAddress`, `explainInvalid`), `apps/api/src/activate.route.test.ts`, `skill/staq/references/claiming.md`

## Context

- A user's Bankr agent called `POST /v1/wallets/:addr/activate` and got
  `400 {"error":"invalid_request"}` on every try, so setup never started and
  the agent told the user STAQ was broken.
- Probing the live API showed which requests it refused: an address whose
  mixed letter case fails its EIP-55 checksum (in the URL or the body), any
  field besides `token` (the user had just agreed a "$300 budget"), no body, or
  the token given as `USDC` instead of its address. The answer named none of
  them, so the agent could not correct itself.
- An all-lowercase address was already accepted, so the checksum gave no
  protection against a mistyped address; it only refused agents that retype an
  address with the wrong letter case.

## Decision

- **Addresses are accepted in any letter case**, in the URL and in request
  bodies, and normalised with `getAddress` before use. Addresses inside signed
  messages keep their strict check, except in a save claim
  ([0022](0022-missed-saves-are-caught-up-within-a-day.md)).
- **Unknown fields are still refused** (the schemas stay `.strict()`), but
  every `invalid_request` now carries a `detail` naming the problem:
  `unknown field budget: send only the fields this call documents`,
  `token is missing`, `token: not a 0x address of 40 hex characters`, or the
  wallet in the URL.
- The skill tells the agent to send `/activate` only `token`, to read `detail`
  and retry, and never to report a refused request as STAQ being down.

## Consequences

- Agents that retype addresses with the wrong case work.
- An agent that sends a wrong request learns why from the answer.
