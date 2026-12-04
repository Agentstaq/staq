# 0014. Cache Bankr Base wallets on X passes

- **Status:** Accepted
- **Date:** 2026-12-04
- **Applies to:** `apps/xbot/schema.sql`, `apps/xbot/src/db.ts`, `apps/xbot/src/bankr.ts`, `apps/xbot/src/handle.ts`, `apps/xbot/src/bot.ts`

## Context

STAQ wants to reward people who receive an X Reserve Pass when the token goes
live. The bot already records the recipient's stable X user ID, the X handle
seen when the pass was issued, a unique pass number, and `issued_at`. Mentions
are processed oldest first and pass numbers are allocated in that order.

Bankr's public address resolver accepts an X username and returns an address
for the requested chain. Bankr documents that resolving an X account that has
never used Bankr may create a Bankr wallet for that account, which its owner
can claim by signing in with that X account:
[Bankr transfer documentation](https://github.com/BankrBot/skills/blob/main/bankr/references/transfers.md).

## Decision

- On a live pass flow, resolve the X username to a Base/EVM Bankr wallet and
  store the username used, the address, the lookup status, and the check time
  on that pass row.
- Dry runs do not call Bankr, because address resolution can create an
  externally claimable wallet.
- A successful address is cached and is not looked up again. A not-found or
  failed lookup does not block the pass or reply; a later qualifying mention
  retries it.
- Keep the first issued X handle and `issued_at` as the pass's attribution
  record. Use `pass_no` as the unambiguous first-to-qualify ordering, since
  two passes may share a timestamp at database precision.
- Existing bot databases receive the new columns with an idempotent migration;
  existing pass rows and numbering are preserved.
- This feature stores recipient details only. It does not send an airdrop.

## Consequences

- The pass table can be queried by `pass_no` to rank recipients and includes
  their first-seen handle and pass issuance time.
- Wallet lookup depends on Bankr's public resolver and can provision a wallet
  for an X account that has not used Bankr before.
- People whose lookup fails and who never comment again remain unresolved;
  the status and check time make those rows identifiable for follow-up.
