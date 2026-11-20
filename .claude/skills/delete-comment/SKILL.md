---
name: delete-comment
description: Remove the comments from part of the STAQ codebase the agreed way. Each comment is classed as tautology, stale, excuse or decision record, then deleted, with an issue filed for each excuse and each decision record moved into an ADR in docs/adr. Finally the comment ratchet is lowered. Use when asked to delete, clean up or reduce comments, or to shrink tools/comments-baseline.json.
argument-hint: "[path, e.g. packages/morpho or apps/api/src/engine]"
---

# Delete comments

The rule and its reasons are in `docs/adr/0001-no-comments.md`; read it first.
This skill clears the comments the ratchet grandfathered, one area at a time.
Each run is one pull request, small enough to review in full.

## 1. Pick the area

- Use the path you were given.
- With none, run `pnpm comments --list ""` and take the package or folder with
  the fewest comment lines that still has some. Small areas make reviewable
  PRs. Don't take a folder that an open PR is changing (`gh pr list`); the
  merge conflicts aren't worth it.
- Branch from an up-to-date master: `chore/comments-<area>`.

## 2. List every comment

`pnpm comments --list <path>` prints each file with the line ranges that hold
comments. Read each file in full: a comment's class depends on the code
around it.

## 3. Class each comment

| Class | It is this when | Action |
|---|---|---|
| **Tautology** | It repeats what the code already shows: the name, the type, the obvious next line. | Delete. |
| **Stale** | It describes code, a file, a flag or behaviour that is no longer there or no longer true. Check before deciding: grep for what it names. | Delete. |
| **Excuse** | It explains away a shortcut, a hack, a "for now", a known gap or a workaround someone should fix. | Delete, and file an issue (step 4). |
| **Decision record** | It records a non-obvious decision and its reason: a constraint, a failure it prevents, a measured fact, why the obvious approach is wrong. | Move it into an ADR (step 5), then delete. |

- **Can't decide between excuse and decision record?** Ask: would a careful
  engineer change this code once they knew the reason? If yes, it's an excuse.
  If the reason is why the code must stay as it is, it's a decision record.
- **When unsure whether something is a decision record, keep it as one.** A
  deleted reason is gone; an ADR can be trimmed later.
- **In this repo, most long comments are decision records.** They cover money,
  custody, signing, the loop guard, on-chain facts and Bankr's behaviour. Keep
  every exact figure, address, error name and source exactly as written.
- **Don't change code in this skill.** No renames, no rewrites, no "while I'm
  here". If a name would carry the reason better, say so in the PR body or an
  issue. Removing the comments is the whole change.

## 4. Excuses: file an issue

One issue per shortcut. Several comments excusing the same shortcut share one.

```sh
gh label create comment-excuse --description "A shortcut a deleted comment excused" --color D93F0B 2>/dev/null || true
gh issue create --label comment-excuse --title "<what should change, as an imperative>" --body-file <file>
```

The body gives:
- the file and symbol;
- the comment's text, quoted exactly;
- what the shortcut is, and what fixing it would take.

Put the issue numbers in the PR body.

## 5. Decision records: move them into an ADR

- Read `docs/adr/README.md`. If an ADR already covers the decision, extend it:
  add to its "Applies to", and to its Context if this comment adds a fact.
- Otherwise write the next numbered ADR from the template there. One ADR per
  decision, not per comment.
- **"Applies to"** names each file and symbol the decision governs, so the
  next person editing that file finds it.
- **Consequences** name the tests that pin the decision, if any. A decision
  nothing tests is worth saying so: it's the most likely to be broken.
- Add or update the row in the README's table.

## 6. Delete, then prove nothing else changed

- Delete the comments.
- Remove blank lines left doubled or dangling by the deletion, and nothing else.
- Then run:

```sh
pnpm comments --verify-unchanged master   # every changed file equals master with comments stripped
pnpm comments --update                    # lock in the lower baseline
pnpm comments && pnpm typecheck && pnpm test
```

`--verify-unchanged` must pass. If it fails, something other than a comment
changed: undo that, don't explain it.

## 7. Open the pull request

- **Title:** `Delete the comments in <area>`
- **Body:**
  - comment lines before and after, for the area and for the repo (the
    `--update` line prints both totals);
  - how many comments of each class;
  - the ADRs written or extended;
  - the issues filed;
  - anything left in place on purpose, and why.
- No AI attribution in commits or the PR.
