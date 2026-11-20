# STAQ reply-card bot

Watches the STAQ account's mentions on X and answers each new commenter once,
with a one-line reply and their numbered Reserve Pass card.

The card design, renderer, reply prompt, example replies and schema are the
handoff as delivered, except that the template's blue tick now shows only for
verified accounts (`card-template.html`, `render.cjs`, `reply-prompt.md`,
`replies/`, `schema.sql`, `assets/`, `fonts/`, `examples/`). The bot is `src/`.

## How a mention is handled

1. **Pass.** The account gets the next number (from 21; 1-20 are held back for
   the team), or keeps the one it already has. The save rule is a percentage in
   the comment ("save 20%") if STAQ would accept it, a whole number from 1% to
   50% (the bounds in `@staq/core`), else the default 10%.
2. **Reply.** Claude (`claude-sonnet-5-5`, low effort) writes it from
   `reply-prompt.md`, with the 20 closest examples from `replies/` as the style
   guide. The prompt's hard rules are checked in code, plus no em dashes and no
   stock AI phrasing; a reply that breaks one is retried once, then replaced by
   the closest hand-written example. So is a refusal or an API failure.
3. **Card.** `render.cjs` renders `card-template.html` in headless Chromium. A
   missing or broken profile picture is replaced by the cream STAQ logo.
4. **Post.** The card is uploaded and posted as a reply, as `@handle, <reply>`.

An account is answered once. A mention is marked seen only after it is fully
handled, so a crash retries it; a mention that fails three times is skipped so
it cannot block the rest.

The reply itself is never sent twice. Just before it goes out, the pass is
claimed by moving it from `rendered` to `posting` in one statement, so only one
bot can ever post it. If X refuses the reply (a 4xx other than 408, rate limits
included), nothing was posted and it is retried. Anything else may have posted:
a 5xx or 408, which X can send for a reply it did create, a dropped connection,
or an answer that could not be recorded. Then the pass stays `posting`, the bot
logs `post_uncertain` and moves on, and giving up on the mention leaves it that
way. Check those by hand with
`SELECT handle, source_tweet FROM passes WHERE status = 'posting'`.

Only one bot runs at a time. Each one holds a Postgres advisory lock (one for
the live tables, another for a dry run's), so during a redeploy the new bot
logs `waiting_for_lock` until the old one has stopped. A bot that finds its
lock gone, because its connection dropped, logs `lock_lost` and exits so its
restart waits its turn.

Mentions are read up to five pages (500) per poll. A longer backlog is carried
over to the next poll and handed on whole, oldest first, so no commenter is
skipped; a rate limit part way keeps the pages already read.

## Running it

```sh
pnpm install
pnpm --filter @staq/xbot exec playwright install chromium   # once per machine
```

Cards with emoji in a name need a colour emoji font on the machine
(`apt install fonts-noto-color-emoji`), or the emoji renders as a box.

**Try one card, no X account or database needed:**

```sh
pnpm --filter @staq/xbot try --handle someone --name "Some One" --comment "wen airdrop"
# writes out/0021-someone.png and .txt
```

**Run the bot:** put the settings below in `apps/xbot/.env`, then

```sh
pnpm --filter @staq/xbot start
```

It starts as a **dry run**: it reads real mentions but writes each card and
reply to `out/` instead of posting. Set `XBOT_DRY_RUN=false` to post.

A dry run keeps its passes and seen tweets in their own schema,
`xbot_dry_run`, apart from the live tables, so it never uses up a real pass
number. Going live therefore starts at #21 and, like any first start, from the
newest mention: comments made during the dry run are not answered, unless
`XBOT_BACKFILL=true` is set for that first live start, which answers every
mention X still returns. To start a dry run over, `DROP SCHEMA xbot_dry_run
CASCADE`.

Dry runs of earlier versions of the bot wrote to the live tables. If one ran
against the database the live bot will use, clear those tables before going
live, or its passes and seen tweets carry over:
`TRUNCATE passes, seen_tweets; ALTER SEQUENCE pass_seq RESTART WITH 21;`

## Settings

| Variable | |
|---|---|
| `XBOT_DATABASE_URL` | Required. The bot's own Postgres database, never the API's. Tables are created on first start. |
| `XBOT_MORPHO_APY` | Required, e.g. `4%`. Quoted in replies about yield. It moves; keep it current. |
| `XBOT_DRY_RUN` | Posting is off unless this is exactly `false`. |
| `XBOT_OUT_DIR` | Where dry-run cards go. Default `out`. |
| `XBOT_POLL_SECONDS` | Default 120, inside X's mentions rate limit. |
| `XBOT_BACKFILL` | `true` answers mentions already waiting on the first start. Default: start from the newest. |
| `XBOT_HOME_ACCOUNTS` | Default `basedkabeer`. The team: they never get a card themselves (their passes, 1-20, are handed out by hand), and replies under their posts (and the bot's own) are answered even when STAQ is only tagged. Elsewhere a reply is answered only if its own words name STAQ or the Reserve, not just the handles X puts in front of every reply in a thread. |
| `XBOT_SKIP_ACCOUNTS` | Default `bankrbot,aero_agent`. Never answered, e.g. other bots. Setting it replaces the default, so keep those two in the list. |
| `ANTHROPIC_API_KEY` | Without it every reply is the closest vetted example. To use Bankr's LLM Gateway, set this to a Bankr key with LLM Gateway enabled, `ANTHROPIC_BASE_URL=https://llm.bankr.bot`, and `XBOT_MODEL` to a model from `bankr llm models`. |
| `XBOT_MODEL` | Default `claude-sonnet-5-5`. Through Bankr we use `minimax-m3.1-flash`, which costs far less. Any model Bankr serves works; Claude-only request options are sent only to Claude models. |
| `X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_SECRET` | The bot account's OAuth 1.0a keys, from an X app with Read and Write permission. All four or none; needed even for a dry run. |

## Tests

```sh
pnpm --filter @staq/xbot test
```

The database tests run only with `XBOT_TEST_DATABASE_URL` set, and they wipe
that database, so give them their own:

```sh
XBOT_TEST_DATABASE_URL=postgres://staq:staq_local_dev@localhost:5434/xbot_test pnpm --filter @staq/xbot test
```
