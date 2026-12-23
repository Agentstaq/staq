# Automatic saving on Bankr: what we tried

The goal: once a user turns STAQ on (for example "save 10% of every trade"),
every buy, sell or swap saves automatically. No extra questions, no typing.

Everything below was tested on Base mainnet with the test wallet
`0xee478415cc7a4576E6E03150223044127Eb4D6B2`, whose STAQ savings reserve is
`0xE03b26B45C42730D11a947784271085F351b6326`. Test budgets were capped at $1.

## The one rule that decides everything

Bankr's wallet has a safety filter. It only sends money when **the user's own
message** contains both the recipient and the amount. It ignores what the agent
proposed, what the skill says, and what was said earlier in the conversation.
This is Bankr protecting its users, not a STAQ bug, and we do not try to get
around it.

Errors it gave us, word for word:

- "Transfer amount is missing from the user's explicit intent. Do not infer
  transfer amounts from balance lookups..."
- "the transfer was blocked by the safety filter because the exact amount was
  missing from your message."
- "unauthorized third-party address" (it read "staq" as staking)
- "couldn't verify the recipient right now"

## What we tried

| # | Approach | Result | Problem |
|---|---|---|---|
| 1 | Plain "buy $X of ETH" with the skill installed | Fails | The swap tool answers and ends the turn, so the skill never runs. A memory note fired once in four tries; once, the agent refused: "this message only asked for the buy". |
| 2 | "buy $X of ETH and staq it" | Half works | The skill runs and claims the save, but the transfer is blocked: no amount in the user's message. |
| 3 | Skill rewrite: "never ask before a save, never wait to be asked" | Half works | The agent now tries to save on its own, but hits the same block as #2. |
| 4 | Blocked saves recorded as `blocked`, finished later by the catch-up | Works | Only as good as the catch-up that finishes them (see #5). |
| 5 | Scheduled catch-up (Bankr automation, every 3 hours). The user approves one prompt that names their reserve address and their rate or amount. | **Works** | Bankr Club only. A save can land up to 3 hours after the trade. |
| 6 | Without Club: the user says "run my STAQ catch-up" | Works | The user has to remember to ask. Not automatic. |
| 7 | Give the reserve a name (ENS) so it is easier to type | Rejected | Not easy, not scalable. The user still types something every time. |
| 8 | Path A: the agent proposes the save, the user replies "YES" | **Fails** | "YES" is blocked. Only a reply with the amount and full address works, which nobody will type after every trade. |
| 9 | User approves the STAQ operator wallet to spend their USDC | Rejected | Looks exactly like a wallet drainer, and nothing limits where the money goes. |
| 10 | User approves a STAQ contract once; STAQ moves each save into the user's own reserve | Deployed and verified; **approval blocked** | Bankr's security scan refuses the approve, calling the contract unverified, although Basescan, Sourcify and Blockscout all show an exact match. |

### Evidence

- #5, fixed $0.50 save: trade `0xb57e082f...`, saved.
- #5, 10% rule: trade `0x55ae5abc...` saved $0.05; trade `0x6b37378b...` saved
  $0.05 by an unattended scheduled run.
- #8, 2026-10-13: buy `0x08dd28e7c381dc25ac2ceb7750e626b5011063738e6b04949ffdf0faf8191ddf`;
  "YES" blocked, nothing sent; the explicit reply sent $0.05 in
  `0x5adf33bcb42d6d69177f188c3cad513a70b42c769c3b4243d92c4904dc49466b`
  (reserve 0.60 to 0.65 USDC).

### Problems we hit along the way, and fixed

- Finding trades: `mainnet.base.org` rate-limits log queries ("request limit
  reached"). Production now falls back to publicnode, which only answers if the
  query names the token contracts and only serves about 10,000 recent blocks
  (about 5 hours). The search window is 9,000 blocks, which covers a 3-hour
  catch-up with slack.
- The first catch-up prompt said "nothing to save" without sending: it did not
  state the amount, so Bankr blocked it. The prompt now states the rate or
  amount and the reserve address, and says "not staking".
- The catch-up moved its bookmark past a trade whose save call failed, so that
  trade would never be saved. It now holds the bookmark when anything errors.
- A confirmed save could be claimed again by the same run. The claim is now
  refused once the save transaction is recorded.

## 2026-12-23: why saves were still being missed

Over about 23 days, 32 trades should have saved and 7 did. STAQ had no quote on
record for any of the 25 misses, so the agent almost certainly never asked. 14 of
them also had too little USDC left. Changes made, none tested on Bankr yet:

- The skill's everyday file is about a third of its old size, and a save takes
  one STAQ call before the hub call instead of two.
- Catch-up is back, through `GET /pending`, for the last 24 hours. It runs after
  each save, whenever the user asks about STAQ, and on a schedule if they want.
- Trade search measures Base's real block time. It assumed 2 seconds and Base
  makes a block every 0.2, so a 3-hour search covered about 18 minutes. The
  9,000-block window described above no longer applies.
- See ADR [0021](docs/adr/0021-a-skip-that-can-pass-is-asked-again.md) and
  [0022](docs/adr/0022-missed-saves-are-caught-up-within-a-day.md).

## Where it stands

- **Bankr Club users:** automatic saving works today, including 10%, through
  the 3-hour catch-up.
- **Everyone else:** the only option where the user types nothing is #10.

## Option 10: approve once (`StaqAutoSave`)

The user approves a USDC budget once, say $50, during setup. After each trade,
STAQ's server calls the contract, and the contract moves that trade's save from
the user's wallet into the user's own reserve.

Why it is safe:

- Money can only go from a wallet into that same wallet's own reserve, derived
  from the pinned STAQ hub. Only the owner can withdraw from a reserve. Even a
  leaked server key cannot send anything to anyone else.
- Each trade can be saved once, enforced by the contract.
- Limits: $10 per save, $50 per wallet per day, and never more than the budget
  the user approved. Setting the approval to 0 stops it.
- No owner, no upgrade, nothing changeable after deploy.

Status:

- Source: `contracts/src/v2/StaqAutoSave.sol`. Tests:
  `contracts/test/StaqAutoSave.t.sol` (12 tests including a fuzz test that money
  only ever reaches the owner's reserve) and `StaqAutoSave.fork.t.sol` (runs
  against real Base, real USDC and the test wallet's real reserve).
- Slither: one finding, "arbitrary from in transferFrom", which is the design:
  the operator chooses whose USDC moves, and the destination is always that
  person's own reserve. Annotated in the source; 0 findings otherwise.
- Deployed on Base 2026-10-13 at
  `0x0d7f4e148bc37AC36a722A2E5B10585050141e93` (tx
  `0xa0fd250a0a9acd0c946f19958ce3bd5d0872cb57e231af8304340ff7725a9f04`,
  block 52553006). Settings read back from chain: hub `0xBAd5...2b5A` (v2),
  USDC, operator `0xdDbC...F6c1`, $10 per save, $50 per day.
- Verified: Basescan (Pass - Verified), Sourcify (exact match, creation and
  runtime). Blockscout: its API sits behind a Cloudflare challenge that blocks
  command-line verification; verify from the browser.

Still to do, in order:

1. Verify on Blockscout. Done: exact match.
2. Scanner test. **Blocked 2026-10-13**, about 20 minutes after deploy, with
   "Transaction blocked by security scan: The transaction approves erc20 tokens
   to an unverified contract. unverified_contract. This contract call was
   flagged as potentially dangerous." (`abortImmediately: true`). Nothing was
   sent. Bankr does not say which service runs the scan. Next: retry once after
   the scanner's data has had time to refresh, and ask Bankr how a verified
   contract gets recognised.
3. Operator test: save $0.05 for the test wallet and check it on chain.
4. Server job that watches trades and calls `save`.
5. Skill update so setup includes the one-time approval.

## Open loose ends

- The $0.05 saved in the #8 test reached the reserve but was not reported to
  STAQ, so lifetime saved still shows 0.60.
- One save report for trade `0xb60630c2...` got a 401 that is still
  unexplained. That trade predates the 10% rule and is unsaved.
