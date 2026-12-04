-- One pass per X account, numbered in order of first comment.
-- Numbers 1-20 are held back for the team / partners (hand out manually).
CREATE SEQUENCE pass_seq START 21;

CREATE TABLE passes (
  x_user_id     TEXT PRIMARY KEY,          -- X account ID (never changes); NOT the @handle
  pass_no       INT  UNIQUE NOT NULL DEFAULT nextval('pass_seq'),
  handle        TEXT NOT NULL,             -- handle at issue time (display only)
  display_name  TEXT,
  save_rule     INT  NOT NULL DEFAULT 10,  -- % taken from the comment, else 10
  source_tweet  TEXT,                      -- the comment that triggered it
  reply_tweet   TEXT,                      -- our reply id once posted
  status        TEXT NOT NULL DEFAULT 'issued', -- issued | rendered | posted | failed
  issued_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  bankr_username TEXT,
  bankr_wallet_address TEXT,
  bankr_wallet_status TEXT NOT NULL DEFAULT 'unchecked',
  bankr_wallet_checked_at TIMESTAMPTZ
);

-- Issue-or-fetch in one atomic step. No row returned => already has a pass.
-- INSERT INTO passes (x_user_id, handle, display_name, save_rule, source_tweet)
-- VALUES ($1,$2,$3,$4,$5) ON CONFLICT (x_user_id) DO NOTHING RETURNING pass_no;

CREATE TABLE seen_tweets (tweet_id TEXT PRIMARY KEY, seen_at TIMESTAMPTZ DEFAULT now()); -- so a comment is never handled twice
