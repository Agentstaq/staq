# 0028. A person moves the live API; the cluster only watches

- **Status:** Accepted
- **Date:** 2026-12-26
- **Applies to:**
  - `infra/cluster/coordinator.py`, `infra/cluster/telegram_notifier.py`
  - `infra/selfhost/switch.py`

## Context

- Railway serves `api.agentstaq.xyz`. The coordinator on the team's PCs picked
  the fastest PC as leader, ran `pg_ctl promote` and pointed the public address
  at that PC. It never looked at Railway.
- No replication was ever set up, so each PC has its own separate database. A
  switch could have sent users to an empty one, where their rules don't exist
  and saving stops.
- `switch.py` moves the data safely, but it needs Railway to be reachable.

## Decision

- **The coordinator never changes DNS or a database.** It ranks the PCs, watches
  the public API and alerts the team.
- **An outage is three failed checks in a row**, while this PC's own connection
  works. One PC speaks for the group.
- **A person moves the API with `switch.py`.** With no command it carries the
  latest data across. `recover` serves from the newest backup, for when Railway
  can't be reached.
- **`recover` refuses while STAQ's API answers anywhere**, even with an error of its
  own, and checks again just before DNS changes. Two live databases would lose saves.
- **`backup` copies Railway's database to one PC.** Each backup names its hub, and
  `recover` refuses one for another hub. The newest 168 are kept, a week at one an hour.

## Consequences

- An outage lasts until somebody acts. Savings stay withdrawable, because they are
  on chain. Catch-up covers trades from the last 24 hours.
- Recovery loses what Railway stored after the newest backup. Going back to Railway
  replaces its copy with the PC's, after backing Railway's up.
- Backups run only if somebody schedules them. The coordinator warns when the newest
  one on its PC is over six hours old, and says nothing on a PC that has none.
- Automatic failover would need replication and a way to keep a single writer.
- `test_coordinator.py` pins that the daemon runs no command. `test_switch.py` pins
  every refusal and the order of the steps.
