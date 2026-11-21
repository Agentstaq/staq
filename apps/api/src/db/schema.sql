-- STAQ schema.
--
-- Money columns are numeric(78,0): base units and micro-dollars are integers,
-- and a float column here would silently round someone's savings.
--
-- `rules`, `nonces`, `quotes` and `reserves` are authoritative. Anything
-- derived from chain events can be dropped and rebuilt.

CREATE TABLE IF NOT EXISTS rules (
  wallet            text        NOT NULL,
  version           integer     NOT NULL,
  enabled           boolean     NOT NULL,
  mode              text        NOT NULL CHECK (mode IN ('percent', 'fixed')),
  rate_bps          numeric(78,0),
  fixed_usd_micros  numeric(78,0),
  types             text[]      NOT NULL,
  message           text        NOT NULL,
  signature         text        NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (wallet, version),
  -- A percent rule has a rate and a fixed rule has an amount. Neither has both.
  CONSTRAINT rule_mode_fields CHECK (
    (mode = 'percent' AND rate_bps IS NOT NULL AND fixed_usd_micros IS NULL) OR
    (mode = 'fixed'   AND fixed_usd_micros IS NOT NULL AND rate_bps IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS rules_wallet_version_idx ON rules (wallet, version DESC);
ALTER TABLE rules ADD COLUMN IF NOT EXISTS stocks_bps numeric(78,0) NOT NULL DEFAULT 0
  CHECK (stocks_bps >= 0 AND stocks_bps <= 10000);

-- Single-use, short-lived challenges for rule changes.
CREATE TABLE IF NOT EXISTS nonces (
  nonce       text        PRIMARY KEY,
  wallet      text        NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);

CREATE INDEX IF NOT EXISTS nonces_expiry_idx ON nonces (expires_at);

-- Reserve registry. Public metadata only: no key material, no key shares, no
-- Dynamic credential. If this table leaks, an attacker learns addresses that
-- are already public on-chain.
CREATE TABLE IF NOT EXISTS reserves (
  wallet            text        PRIMARY KEY,
  reserve_address   text        NOT NULL UNIQUE,
  chain_id          integer     NOT NULL,
  custody_model     text        NOT NULL CHECK (custody_model IN ('delegated', 'server_wallet')),
  dynamic_wallet_id text,
  created_at        timestamptz NOT NULL DEFAULT now()
);

-- The audit trail: every allocate/skip decision with the inputs that produced it.
CREATE TABLE IF NOT EXISTS quotes (
  ref               text        PRIMARY KEY,
  wallet            text        NOT NULL,
  chain_id          integer     NOT NULL,
  source_tx         text        NOT NULL,
  rule_version      integer,
  tx_type           text,
  value_usd_micros  numeric(78,0),
  alloc_usd_micros  numeric(78,0),
  token             text,
  amount            numeric(78,0),
  price_sources     text[],
  decision          text        NOT NULL CHECK (decision IN ('allocate', 'skip')),
  skip_reason       text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  -- One source transaction produces at most one quote, on any chain.
  CONSTRAINT quotes_source_unique UNIQUE (chain_id, source_tx)
);

CREATE INDEX IF NOT EXISTS quotes_wallet_idx ON quotes (wallet, created_at DESC);
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS stocks_share numeric(78,0);
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS index_buy numeric(78,0);
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS stocks jsonb;

-- One row per save the agent is about to transfer. The primary key is what
-- makes it atomic: two workers handling the same source transaction both try
-- to insert, exactly one succeeds, and only that one transfers. `claimant` is
-- the winning worker's own random value, so it can retry and be recognised.
CREATE TABLE IF NOT EXISTS save_claims (
  chain_id    integer     NOT NULL,
  source_tx   text        NOT NULL,
  wallet      text        NOT NULL,
  claimant    text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chain_id, source_tx)
);

-- Filled in once the save's own transfer is verified on chain. Only these count
-- as saved: an allocation that was quoted but never sent is not savings.
ALTER TABLE save_claims ADD COLUMN IF NOT EXISTS save_tx text;
ALTER TABLE save_claims ADD COLUMN IF NOT EXISTS saved_usd_micros numeric(78,0);
ALTER TABLE save_claims ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
ALTER TABLE save_claims ADD COLUMN IF NOT EXISTS index_bought numeric(78,0);
ALTER TABLE save_claims ADD COLUMN IF NOT EXISTS buy_tx text;
-- One transfer can confirm one save, never two.
CREATE UNIQUE INDEX IF NOT EXISTS save_claims_save_tx_idx ON save_claims (save_tx);
CREATE UNIQUE INDEX IF NOT EXISTS save_claims_buy_tx_idx ON save_claims (buy_tx);

-- Reserve actions: deposits into a vault, redemptions, and claims.
-- `action_id` is deterministic, so a retry lands on the same row instead of
-- signing twice.
CREATE TABLE IF NOT EXISTS reserve_actions (
  action_id         text        PRIMARY KEY,
  wallet            text        NOT NULL,
  reserve_address   text        NOT NULL,
  kind              text        NOT NULL CHECK (kind IN ('deposit', 'redeem', 'claim')),
  token             text        NOT NULL,
  amount            numeric(78,0) NOT NULL,
  value_usd_micros  numeric(78,0) NOT NULL DEFAULT 0,
  status            text        NOT NULL CHECK (status IN ('claimed', 'submitted', 'confirmed', 'failed')),
  tx_hash           text,
  policy_summary    text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  completed_at      timestamptz
);

CREATE INDEX IF NOT EXISTS reserve_actions_daily_idx
  ON reserve_actions (reserve_address, created_at DESC);

-- Indexer-owned, rebuildable from chain at any time.
CREATE TABLE IF NOT EXISTS allocations (
  ref           text        PRIMARY KEY,
  wallet        text        NOT NULL,
  chain_id      integer     NOT NULL,
  token         text        NOT NULL,
  amount        numeric(78,0) NOT NULL,
  tx_hash       text        NOT NULL,
  block_number  numeric(78,0) NOT NULL,
  log_index     integer     NOT NULL
);

CREATE INDEX IF NOT EXISTS allocations_wallet_idx ON allocations (wallet, block_number DESC);
