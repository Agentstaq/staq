import { randomBytes } from "node:crypto";
import type { Address, Hash, Hex } from "viem";
import { BPS_DENOMINATOR, splitOf, type Rule, type TxType } from "@staq/core";
import type { Db } from "./client.ts";
import { RETRYABLE_SKIPS, SKIPS_LISTED_AGAIN } from "../engine/retryable.ts";
import { readStocksPlan, storeStocksPlan, type StocksPlan, type StoredStocksPlan } from "../engine/stocks.ts";

/**
 * Data access.
 *
 * Two rules run through this file. Writes that must not race are single
 * statements with a unique constraint or a conditional UPDATE, never
 * check-then-write in application code. And money is read back as bigint at the
 * boundary, so nothing downstream ever sees a string that looks like a number.
 */

/**
 * A rule as stored, with its identity attached.
 *
 * An intersection rather than an interface extending `Rule`, because `Rule` is
 * a discriminated union: extending it would collapse the union and let a
 * percent rule be built without a rate.
 */
export type StoredRule = Rule & {
  readonly wallet: Address;
  readonly version: number;
};

export interface QuoteRow {
  readonly ref: Hash;
  readonly wallet: Address;
  readonly chainId: number;
  readonly sourceTx: Hash;
  readonly ruleVersion?: number;
  readonly txType?: TxType;
  readonly valueUsdMicros?: bigint;
  readonly allocUsdMicros?: bigint;
  readonly token?: Address;
  readonly amount?: bigint;
  readonly priceSources?: string[];
  readonly decision: "allocate" | "skip";
  readonly skipReason?: string;
  readonly stocks?: StocksPlan;
}

export const UNCONFIRMED_BUY_GRACE_SECONDS = 3_600;
export const CLAIM_IN_FLIGHT_SECONDS = 600;

export class Repos {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  // ---------------------------------------------------------------- rules

  async latestRule(wallet: Address): Promise<StoredRule | undefined> {
    const rows = await this.db<
      {
        wallet: string;
        version: number;
        enabled: boolean;
        mode: "percent" | "fixed";
        rate_bps: string | null;
        fixed_usd_micros: string | null;
        types: string[];
        stocks_bps: string;
      }[]
    >`
      SELECT wallet, version, enabled, mode, rate_bps, fixed_usd_micros, types, stocks_bps
      FROM rules
      WHERE wallet = ${wallet.toLowerCase()}
      ORDER BY version DESC
      LIMIT 1
    `;

    const row = rows[0];
    if (!row) return undefined;

    const stocksBps = BigInt(row.stocks_bps);
    const common = {
      wallet: wallet as Address,
      version: row.version,
      enabled: row.enabled,
      types: row.types as TxType[],
      split: { morphoBps: BPS_DENOMINATOR - stocksBps, stocksBps },
    };

    return row.mode === "percent"
      ? { ...common, mode: "percent", rateBps: BigInt(row.rate_bps ?? "0") }
      : { ...common, mode: "fixed", fixedUsdMicros: BigInt(row.fixed_usd_micros ?? "0") };
  }

  /**
   * Write a new rule version and consume the nonce in the same transaction.
   *
   * These two must be atomic. If the nonce were marked used separately, two
   * concurrent requests with the same signed message could both pass the nonce
   * check and write conflicting rule versions.
   */
  async insertRuleVersion(input: {
    wallet: Address;
    rule: Rule;
    nonce: string;
    message: string;
    signature: Hex;
  }): Promise<{ version: number } | { error: "nonce_used_or_expired" }> {
    const wallet = input.wallet.toLowerCase();

    return this.db.begin(async (tx) => {
      const consumed = await tx`
        UPDATE nonces
        SET used_at = now()
        WHERE nonce = ${input.nonce}
          AND wallet = ${wallet}
          AND used_at IS NULL
          AND expires_at > now()
        RETURNING nonce
      `;

      if (consumed.length === 0) return { error: "nonce_used_or_expired" as const };

      const rateBps = input.rule.mode === "percent" ? input.rule.rateBps.toString() : null;
      const fixed = input.rule.mode === "fixed" ? input.rule.fixedUsdMicros.toString() : null;
      const stocksBps = splitOf(input.rule).stocksBps.toString();

      const inserted = await tx<{ version: number }[]>`
        INSERT INTO rules (wallet, version, enabled, mode, rate_bps, fixed_usd_micros, types, stocks_bps, message, signature)
        SELECT
          ${wallet},
          COALESCE(MAX(version), 0) + 1,
          ${input.rule.enabled},
          ${input.rule.mode},
          ${rateBps},
          ${fixed},
          ${input.rule.types as unknown as string[]},
          ${stocksBps},
          ${input.message},
          ${input.signature}
        FROM rules WHERE wallet = ${wallet}
        RETURNING version
      `;

      return { version: inserted[0]!.version };
    });
  }

  // --------------------------------------------------------------- nonces

  async issueNonce(wallet: Address, ttlSeconds = 300): Promise<string> {
    const nonce = randomBytes(32).toString("hex"); // 256 bits
    await this.db`
      INSERT INTO nonces (nonce, wallet, expires_at)
      VALUES (${nonce}, ${wallet.toLowerCase()}, now() + make_interval(secs => ${ttlSeconds}))
    `;
    return nonce;
  }

  /**
   * Spend a nonce outside a rule write.
   *
   * A single conditional UPDATE, so two concurrent requests carrying the same
   * signed authorisation cannot both win: the second updates zero rows.
   */
  async consumeNonce(nonce: string, wallet: Address): Promise<boolean> {
    const consumed = await this.db`
      UPDATE nonces
      SET used_at = now()
      WHERE nonce = ${nonce}
        AND wallet = ${wallet.toLowerCase()}
        AND used_at IS NULL
        AND expires_at > now()
      RETURNING nonce
    `;
    return consumed.length > 0;
  }

  /**
   * Delete nonces that can no longer be used.
   *
   * `/v1/auth/nonce` is unauthenticated and writes a row per call, so without
   * this the table grows for as long as the service runs and anyone can make
   * it grow. An expired or spent nonce has no audit value: what it authorised
   * is recorded in `rules`, which is the audit trail.
   *
   * Spent rows are kept for a grace period rather than deleted the moment they
   * are used, so that a replay inside that window still fails on `used_at`
   * rather than being indistinguishable from a nonce that never existed.
   */
  async pruneNonces(spentGraceSeconds = 3_600): Promise<number> {
    const deleted = await this.db`
      DELETE FROM nonces
      WHERE (used_at IS NULL AND expires_at < now())
         OR (used_at IS NOT NULL
             AND used_at < now() - make_interval(secs => ${spentGraceSeconds}))
      RETURNING nonce
    `;
    return deleted.length;
  }

  // --------------------------------------------------------------- quotes

  async upsertQuote(quote: QuoteRow): Promise<QuoteRow> {
    await this.db`
      INSERT INTO quotes (
        ref, wallet, chain_id, source_tx, rule_version, tx_type,
        value_usd_micros, alloc_usd_micros, token, amount, price_sources,
        decision, skip_reason, stocks_share, index_buy, stocks
      ) VALUES (
        ${quote.ref}, ${quote.wallet.toLowerCase()}, ${quote.chainId}, ${quote.sourceTx},
        ${quote.ruleVersion ?? null}, ${quote.txType ?? null},
        ${quote.valueUsdMicros?.toString() ?? null}, ${quote.allocUsdMicros?.toString() ?? null},
        ${quote.token ?? null}, ${quote.amount?.toString() ?? null},
        ${(quote.priceSources ?? []) as unknown as string[]},
        ${quote.decision}, ${quote.skipReason ?? null},
        ${quote.stocks?.shareOfSave.toString() ?? null},
        ${quote.stocks?.buy?.amountIn.toString() ?? null},
        ${quote.stocks === undefined ? null : this.db.json(storeStocksPlan(quote.stocks))}
      )
      ON CONFLICT (ref) DO UPDATE SET
        wallet = EXCLUDED.wallet, rule_version = EXCLUDED.rule_version, tx_type = EXCLUDED.tx_type,
        value_usd_micros = EXCLUDED.value_usd_micros, alloc_usd_micros = EXCLUDED.alloc_usd_micros,
        token = EXCLUDED.token, amount = EXCLUDED.amount, price_sources = EXCLUDED.price_sources,
        decision = EXCLUDED.decision, skip_reason = EXCLUDED.skip_reason,
        stocks_share = EXCLUDED.stocks_share, index_buy = EXCLUDED.index_buy, stocks = EXCLUDED.stocks,
        created_at = now()
      WHERE quotes.decision = 'skip' AND (
        (quotes.wallet = EXCLUDED.wallet AND quotes.skip_reason IN ${this.db([...RETRYABLE_SKIPS])})
        OR (quotes.wallet <> EXCLUDED.wallet AND EXCLUDED.decision = 'allocate')
      )
    `;

    const existing = await this.findQuote(quote.ref);
    return existing ?? quote;
  }

  async findQuote(ref: Hash): Promise<QuoteRow | undefined> {
    const rows = await this.db<
      {
        ref: string;
        wallet: string;
        chain_id: number;
        source_tx: string;
        rule_version: number | null;
        tx_type: string | null;
        value_usd_micros: string | null;
        alloc_usd_micros: string | null;
        token: string | null;
        amount: string | null;
        price_sources: string[] | null;
        decision: "allocate" | "skip";
        skip_reason: string | null;
        stocks: StoredStocksPlan | null;
      }[]
    >`SELECT * FROM quotes WHERE ref = ${ref}`;

    const row = rows[0];
    if (!row) return undefined;

    return {
      ref: row.ref as Hash,
      wallet: row.wallet as Address,
      chainId: row.chain_id,
      sourceTx: row.source_tx as Hash,
      ...(row.rule_version === null ? {} : { ruleVersion: row.rule_version }),
      ...(row.tx_type === null ? {} : { txType: row.tx_type as TxType }),
      ...(row.value_usd_micros === null ? {} : { valueUsdMicros: BigInt(row.value_usd_micros) }),
      ...(row.alloc_usd_micros === null ? {} : { allocUsdMicros: BigInt(row.alloc_usd_micros) }),
      ...(row.token === null ? {} : { token: row.token as Address }),
      ...(row.amount === null ? {} : { amount: BigInt(row.amount) }),
      ...(row.price_sources === null ? {} : { priceSources: row.price_sources }),
      decision: row.decision,
      ...(row.skip_reason === null ? {} : { skipReason: row.skip_reason }),
      ...(row.stocks === null ? {} : { stocks: readStocksPlan(row.stocks) }),
    };
  }

  async waitingForStocks(wallet: Address): Promise<bigint> {
    const rows = await this.db<{ owed: string; bought: string }[]>`
      SELECT
        COALESCE(SUM(q.stocks_share) FILTER (WHERE c.confirmed_at IS NOT NULL), 0) AS owed,
        COALESCE(SUM(
          CASE
            WHEN c.confirmed_at IS NOT NULL THEN COALESCE(c.index_bought, q.index_buy)
            WHEN to_timestamp((q.stocks->'buy'->>'deadline')::double precision)
              > now() - make_interval(secs => ${UNCONFIRMED_BUY_GRACE_SECONDS}) THEN q.index_buy
          END
        ), 0) AS bought
      FROM quotes q
      LEFT JOIN save_claims c ON c.chain_id = q.chain_id AND c.source_tx = lower(q.source_tx)
      WHERE q.wallet = ${wallet.toLowerCase()} AND q.decision = 'allocate' AND q.stocks_share IS NOT NULL
    `;
    const owed = BigInt(rows[0]?.owed ?? "0");
    const bought = BigInt(rows[0]?.bought ?? "0");
    return owed > bought ? owed - bought : 0n;
  }

  async recentQuotes(wallet: Address, limit = 25): Promise<QuoteRow[]> {
    const rows = await this.db<{ ref: string }[]>`
      SELECT ref FROM quotes
      WHERE wallet = ${wallet.toLowerCase()} AND decision = 'allocate'
      ORDER BY created_at DESC
      LIMIT ${limit}
    `;

    const quotes = await Promise.all(rows.map((row) => this.findQuote(row.ref as Hash)));
    return quotes.filter((quote): quote is QuoteRow => quote !== undefined);
  }

  // ------------------------------------------------------------- reserves

  async findReserve(wallet: Address) {
    const rows = await this.db<
      {
        wallet: string;
        reserve_address: string;
        chain_id: number;
        custody_model: "delegated" | "server_wallet";
        dynamic_wallet_id: string | null;
      }[]
    >`SELECT * FROM reserves WHERE wallet = ${wallet.toLowerCase()}`;

    const row = rows[0];
    if (!row) return undefined;

    return {
      wallet: row.wallet as Address,
      reserveAddress: row.reserve_address as Address,
      chainId: row.chain_id,
      custodyModel: row.custody_model,
      dynamicWalletId: row.dynamic_wallet_id ?? undefined,
    };
  }

  /**
   * Register a reserve, once.
   *
   * The unique constraint on `wallet` is what makes this safe under
   * concurrency: a second enable request cannot create a second reserve and
   * quietly repoint the user's savings at it.
   */
  async registerReserve(input: {
    wallet: Address;
    reserveAddress: Address;
    chainId: number;
    custodyModel: "delegated" | "server_wallet";
    dynamicWalletId?: string;
  }): Promise<{ created: boolean }> {
    const inserted = await this.db`
      INSERT INTO reserves (wallet, reserve_address, chain_id, custody_model, dynamic_wallet_id)
      VALUES (
        ${input.wallet.toLowerCase()}, ${input.reserveAddress}, ${input.chainId},
        ${input.custodyModel}, ${input.dynamicWalletId ?? null}
      )
      ON CONFLICT (wallet) DO NOTHING
      RETURNING wallet
    `;

    return { created: inserted.length > 0 };
  }

  /** When the rule in force was signed, in unix seconds. Undefined when there is none or it is paused. */
  async ruleSince(wallet: Address): Promise<bigint | undefined> {
    const rows = await this.db<{ enabled: boolean; at: string }[]>`
      SELECT enabled, extract(epoch FROM created_at)::bigint::text AS at
      FROM rules WHERE wallet = ${wallet.toLowerCase()}
      ORDER BY version DESC LIMIT 1
    `;
    const row = rows[0];
    return row && row.enabled ? BigInt(row.at) : undefined;
  }

  // ----------------------------------------------------------- save claims

  async settledSources(chainId: number, wallet: Address, txHashes: readonly Hash[]): Promise<Set<string>> {
    if (txHashes.length === 0) return new Set();
    const lowered = txHashes.map((hash) => hash.toLowerCase());
    const rows = await this.db<{ source_tx: string }[]>`
      SELECT c.source_tx FROM save_claims c
      LEFT JOIN quotes q ON q.chain_id = c.chain_id AND lower(q.source_tx) = c.source_tx
      WHERE c.chain_id = ${chainId} AND c.source_tx IN ${this.db(lowered)}
        AND (c.confirmed_at IS NOT NULL
          OR q.index_buy IS NOT NULL
          OR c.created_at > now() - make_interval(secs => ${CLAIM_IN_FLIGHT_SECONDS}))
      UNION
      SELECT lower(source_tx) AS source_tx FROM quotes
      WHERE chain_id = ${chainId} AND lower(source_tx) IN ${this.db(lowered)}
        AND (
          (wallet = ${wallet.toLowerCase()} AND decision = 'skip' AND skip_reason NOT IN ${this.db([...SKIPS_LISTED_AGAIN])})
          OR (wallet <> ${wallet.toLowerCase()} AND decision = 'allocate')
        )
    `;
    return new Set(rows.map((row) => row.source_tx));
  }

  async claimSave(input: {
    chainId: number;
    sourceTx: Hash;
    wallet: Address;
    claimant: string;
  }): Promise<"won" | "taken"> {
    const sourceTx = input.sourceTx.toLowerCase();
    const wallet = input.wallet.toLowerCase();

    const inserted = await this.db`
      INSERT INTO save_claims (chain_id, source_tx, wallet, claimant)
      VALUES (${input.chainId}, ${sourceTx}, ${wallet}, ${input.claimant})
      ON CONFLICT (chain_id, source_tx) DO UPDATE SET claimant = EXCLUDED.claimant, created_at = now()
      WHERE save_claims.wallet = EXCLUDED.wallet
        AND save_claims.confirmed_at IS NULL
        AND save_claims.created_at <= now() - make_interval(secs => ${CLAIM_IN_FLIGHT_SECONDS})
        AND NOT EXISTS (
          SELECT 1 FROM quotes q
          WHERE q.chain_id = save_claims.chain_id AND lower(q.source_tx) = save_claims.source_tx
            AND q.index_buy IS NOT NULL)
      RETURNING claimant
    `;
    if (inserted.length > 0) return "won";

    // The holder may ask again, which is how a save the wallet refused before
    // broadcasting is finished later. Once a transfer is confirmed against the
    // claim, nobody holds it any more, the holder included.
    const rows = await this.db<{ wallet: string; claimant: string; confirmed_at: Date | null }[]>`
      SELECT wallet, claimant, confirmed_at FROM save_claims
      WHERE chain_id = ${input.chainId} AND source_tx = ${sourceTx}
    `;
    const held = rows[0];
    return held && held.confirmed_at === null && held.wallet === wallet && held.claimant === input.claimant
      ? "won"
      : "taken";
  }

  /**
   * Record a verified save against its claim. True if this transfer is now the
   * claim's confirmation, including when it already was; false if the claim is
   * missing, belongs to another wallet, or was confirmed by another transfer.
   */
  async confirmSave(input: {
    chainId: number;
    sourceTx: Hash;
    wallet: Address;
    saveTx?: Hash;
    buyTx?: Hash;
    usdMicros: bigint;
    indexBought?: bigint;
  }): Promise<boolean> {
    const sourceTx = input.sourceTx.toLowerCase();
    const saveTx = input.saveTx?.toLowerCase() ?? null;
    const buyTx = input.buyTx?.toLowerCase() ?? null;
    if (saveTx === null && buyTx === null) return false;

    try {
      await this.db`
        UPDATE save_claims
        SET save_tx = ${saveTx}, buy_tx = ${buyTx}, saved_usd_micros = ${input.usdMicros.toString()},
            index_bought = ${input.indexBought?.toString() ?? null}, confirmed_at = now()
        WHERE chain_id = ${input.chainId} AND source_tx = ${sourceTx}
          AND wallet = ${input.wallet.toLowerCase()} AND confirmed_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM save_claims other
            WHERE NOT (other.chain_id = ${input.chainId} AND other.source_tx = ${sourceTx})
              AND ((${saveTx}::text IS NOT NULL AND other.buy_tx = ${saveTx})
                OR (${buyTx}::text IS NOT NULL AND other.save_tx = ${buyTx}))
          )
      `;
    } catch {
      return false; // that transfer already confirms a different save
    }
    const rows = await this.db<{ save_tx: string | null; buy_tx: string | null; confirmed_at: Date | null }[]>`
      SELECT save_tx, buy_tx, confirmed_at FROM save_claims WHERE chain_id = ${input.chainId} AND source_tx = ${sourceTx}
        AND wallet = ${input.wallet.toLowerCase()}
    `;
    const row = rows[0];
    return row !== undefined && row.confirmed_at !== null && row.save_tx === saveTx && row.buy_tx === buyTx;
  }

  /** Verified saves only: what actually arrived in the reserve, never what was quoted. */
  async savedTotals(wallet: Address): Promise<{ usdMicros: bigint; sources: Set<string> }> {
    const rows = await this.db<{ source_tx: string; saved_usd_micros: string }[]>`
      SELECT source_tx, saved_usd_micros FROM save_claims
      WHERE wallet = ${wallet.toLowerCase()} AND confirmed_at IS NOT NULL
    `;
    return {
      usdMicros: rows.reduce((sum, row) => sum + BigInt(row.saved_usd_micros), 0n),
      sources: new Set(rows.map((row) => row.source_tx)),
    };
  }

  // ------------------------------------------------------- reserve actions

  /**
   * Reserve an action id. False means it was already taken: do not sign again.
   *
   * An id whose earlier attempt is marked `failed` can be claimed again: that
   * attempt signed nothing that reached the chain, so retrying it is not a
   * double-fire. An id that is `claimed` (in flight) or `submitted` stays taken.
   */
  async claimAction(input: {
    actionId: Hex;
    wallet: Address;
    reserveAddress: Address;
    kind: "deposit" | "redeem" | "claim";
    token: Address;
    amount: bigint;
    valueUsdMicros: bigint;
  }): Promise<boolean> {
    const inserted = await this.db`
      INSERT INTO reserve_actions (
        action_id, wallet, reserve_address, kind, token, amount, value_usd_micros, status
      ) VALUES (
        ${input.actionId}, ${input.wallet.toLowerCase()}, ${input.reserveAddress},
        ${input.kind}, ${input.token}, ${input.amount.toString()},
        ${input.valueUsdMicros.toString()}, 'claimed'
      )
      ON CONFLICT (action_id) DO UPDATE
        SET status = 'claimed', completed_at = NULL,
            value_usd_micros = EXCLUDED.value_usd_micros
        WHERE reserve_actions.status = 'failed'
      RETURNING action_id
    `;

    return inserted.length > 0;
  }

  async completeAction(actionId: Hex, txHash: Hash, summary?: string): Promise<void> {
    await this.db`
      UPDATE reserve_actions
      SET status = 'submitted', tx_hash = ${txHash}, policy_summary = ${summary ?? null},
          completed_at = now()
      WHERE action_id = ${actionId}
    `;
  }

  async failAction(actionId: Hex): Promise<void> {
    await this.db`
      UPDATE reserve_actions SET status = 'failed', completed_at = now()
      WHERE action_id = ${actionId}
    `;
  }

  /** Rolling 24-hour spend for a reserve, used for the daily cap. */
  async spentTodayUsdMicros(reserve: Address): Promise<bigint> {
    const rows = await this.db<{ total: string | null }[]>`
      SELECT COALESCE(SUM(value_usd_micros), 0)::text AS total
      FROM reserve_actions
      WHERE reserve_address = ${reserve}
        AND status <> 'failed'
        AND created_at > now() - interval '24 hours'
    `;
    return BigInt(rows[0]?.total ?? "0");
  }
}
