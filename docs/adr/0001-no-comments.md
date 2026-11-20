# 0001. No comments in code; decisions live in ADRs

- **Status:** Accepted
- **Date:** 2026-11-20
- **Applies to:** every file `pnpm comments` checks; `tools/comments.ts`, `tools/comments-baseline.json`

## Context

Comments in this repo had become a second copy of the code that nothing checks.
Four kinds turned up:

- **Tautology:** repeats what the code already says.
- **Stale:** describes code or behaviour that has since changed.
- **Excuse:** explains away a shortcut, which then gets copied as if it were the pattern.
- **Decision record:** a non-obvious decision and why it was made.

Only the last kind is worth keeping, and it is easier to find, review and keep
current in one place than spread through the files it touches.

## Decision

- **No new comments.** `pnpm comments` (`tools/comments.ts`) runs in CI and fails
  when any file has more comment lines than `tools/comments-baseline.json` records.
- **A ratchet for the old ones.** Existing comments are recorded in the baseline
  and removed over time with the `/delete-comment` skill:
  - tautologies and stale comments are deleted;
  - excuses are deleted, and the shortcut gets a GitHub issue labelled `comment-excuse`;
  - decision records move into an ADR here.
- **The baseline only goes down.** `pnpm comments --update` refuses to record an
  increase. CI fails until a decrease is recorded, so removed comments can't
  quietly come back.
- **Out of scope:**
  - `contracts/src`: deployed and verified on Base. The source is hashed into
    the bytecode's metadata, so editing even a comment breaks the match with what is
    on chain.
  - `contracts/lib`: vendored.
  - `apps/frontend/site`: shipped exactly as it sits.
  - `apps/xbot/render.cjs` and `apps/xbot/schema.sql`: kept exactly as the design
    handoff delivered them.
- **Not comments:** shebangs, a Dockerfile's `# syntax=`, `// @ts-expect-error`,
  `/// <reference>` and `// SPDX-License-Identifier:`. Tools read these.
- **What counts:**
  - In TypeScript and JavaScript, every line a comment touches, trailing comments
    included. The TypeScript parser finds them, so `//` in a string or URL is never
    mistaken for one.
  - In SQL, YAML, TOML, Python, shell, Dockerfiles and Solidity tests and
    scripts, whole-line comments only.

## Consequences

- The reason behind a non-obvious line no longer sits next to it. Before changing
  a file, check the index in `docs/adr/README.md` for ADRs that apply to it.
- Prefer saying it in code: a name that states the intent, or a test that pins
  the behaviour. Write an ADR only for a decision that neither can carry.
- `pnpm comments --verify-unchanged master` proves a cleanup changed comments only:
  every changed file must be identical to master with comments stripped.
