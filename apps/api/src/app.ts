import { Hono } from "hono";
import { getAddress, isAddress, type Address, type Hash, type Hex } from "viem";
import { z } from "zod";
import { isSkip, TX_TYPES, type TxType } from "@staq/core";
import { BaseAdapter, hasCode, TOKENS } from "@staq/chains";
import { publicConfig, type Config } from "./config.ts";
import type { Repos } from "./db/repos.ts";
import { verifyActionMessage, verifyRuleUpdate, verifySaveClaim } from "./auth/verify.ts";
import { formatRuleMessage, templateRule } from "./auth/message.ts";
import { describeError } from "./http/describeError.ts";
import { quote } from "./engine/quote.ts";
import { takeSave } from "./engine/save.ts";
import { findPending } from "./engine/pending.ts";
import { chainRecentTxs, type LogClient } from "./engine/history.ts";
import { checkReportedSave, type SaveReceipt } from "./engine/confirm.ts";
import { savingsBuckets } from "./engine/stocks.ts";
import { planStocksConvert } from "./engine/convert.ts";
import { readPosition, vaultFor, type VaultReadClient } from "@staq/morpho";
import { encode, errorBody } from "./http/json.ts";
import { callerIp, callerIpAndWallet, rateLimit } from "./http/rateLimit.ts";
import type { ReserveService } from "./reserve/service.ts";

export interface AppDeps {
  readonly config: Config;
  /**
   * Whether an operator signer was actually built, which is not the same as
   * whether one was configured. Health reports this, so a deployment whose
   * yield credentials are malformed says so instead of claiming otherwise.
   */
  readonly signingAvailable?: boolean;
  readonly adapter: BaseAdapter;
  readonly repos: Repos;
  readonly reserveService: ReserveService;
}

const isAnyCaseAddress = (value: string) => isAddress(value, { strict: false });

const addressParam = z.string().refine(isAnyCaseAddress, "not a 0x address of 40 hex characters");

const URL_WALLET_PROBLEM = "the wallet in the URL is not a 0x address of 40 hex characters";

function explainInvalid(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      if (issue.code === "unrecognized_keys") return `unknown field ${issue.keys.join(", ")}: send only the fields this call documents`;
      const field = issue.path.join(".") || "body";
      if (issue.code === "invalid_type" && issue.received === "undefined") return `${field} is missing`;
      return `${field}: ${issue.message}`;
    })
    .join("; ");
}

const convertSchema = z.object({ shares: z.string().regex(/^[1-9][0-9]{0,77}$/) }).strict();

export const STOCKS_VIEW_FRESH_MS = 30_000;

const quoteSchema = z
  .object({
    chainId: z.number().int(),
    txHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/),
    wallet: addressParam,
    intent: z.enum(TX_TYPES).optional(),
  })
  .strict(); // unknown fields are rejected, not ignored

const nonceSchema = z.object({ wallet: addressParam }).strict();

const txHashParam = z.string().regex(/^0x[a-fA-F0-9]{64}$/);
const SAVED_ON_CHAIN = "saved-on-chain";

const confirmSchema = z
  .object({ sourceTxHash: txHashParam, saveTxHash: txHashParam.optional(), buyTxHash: txHashParam.optional() })
  .strict()
  .refine((body) => body.saveTxHash !== undefined || body.buyTxHash !== undefined);

/** A signed save claim, plus the trade type only when the user said it. */
const saveSchema = z
  .object({
    message: z.string().min(1).max(2_000),
    signature: z.string().regex(/^0x[a-fA-F0-9]+$/),
    intent: z.enum(TX_TYPES).optional(),
  })
  .strict();

/** Which token's allowance to use if activation needs the ERC-20 path. */
const activateSchema = z.object({ token: addressParam }).strict();

/**
 * Reserve actions carry a signed message rather than a session, so the
 * authority to move a user's savings always traces back to that user's key.
 */
const reserveActionSchema = z
  .object({
    token: addressParam,
    message: z.string().min(1).max(2_000),
    signature: z.string().regex(/^0x[a-fA-F0-9]+$/),
  })
  .strict();

const ruleSchema = z
  .object({
    message: z.string().min(1).max(2_000),
    signature: z.string().regex(/^0x[a-fA-F0-9]+$/),
  })
  .strict();

export function createApp(deps: AppDeps) {
  const app = new Hono();
  const { config, adapter, repos, reserveService } = deps;
  const signingAvailable = deps.signingAvailable ?? config.canSign;

  /**
   * The user's reserve, registered on first use.
   *
   * Nothing is created here in the off-chain sense: the address is derived by
   * the hub from the user's own wallet, so it exists before anything is
   * deployed and cannot differ between two callers. The database row is a
   * cache of a fact the chain already decides, which is why registering twice
   * is harmless and why losing this table costs nothing.
   */
  async function ensureReserve(wallet: Address) {
    const existing = await repos.findReserve(wallet);
    if (existing) return existing;

    try {
      const reserveAddress = await adapter.reserveOf(wallet);
      await repos.registerReserve({
        wallet,
        reserveAddress,
        chainId: adapter.chainId,
        custodyModel: config.env.RESERVE_CUSTODY,
      });
    } catch {
      // The hub is unreachable or unset. A rule change must still succeed: the
      // user's instruction does not depend on our RPC, and the address is
      // derivable later. Quotes refuse until it resolves, so the failure mode
      // is a missed save, not a save to nowhere.
      return undefined;
    }

    return repos.findReserve(wallet);
  }

  app.use("/v1/*", rateLimit(config.env.RATE_LIMIT_PER_IP_PER_MINUTE, callerIp(config.env.CLIENT_IP_HEADER)));
  app.use("/v1/*", rateLimit(config.env.RATE_LIMIT_PER_MINUTE, callerIpAndWallet(config.env.CLIENT_IP_HEADER)));

  /**
   * CORS, for the browser screen that lets a user set their rule.
   *
   * An explicit allowlist, echoed back only on an exact match. No wildcard and
   * no credentials: a request either comes from an origin that was configured
   * or it gets no CORS headers and the browser refuses it. Server-side callers
   * such as the Bankr agent send no `Origin` and are unaffected either way,
   * which is why this is not a security control, only a browser one.
   */
  if (config.env.CORS_ORIGINS.length > 0) {
    const allowed = new Set(config.env.CORS_ORIGINS);

    app.use("/v1/*", async (c, next) => {
      const origin = c.req.header("origin");

      if (origin !== undefined && allowed.has(origin)) {
        c.header("Access-Control-Allow-Origin", origin);
        // The response differs by origin, so a shared cache must not serve one
        // origin's response to another.
        c.header("Vary", "Origin");
        c.header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
        c.header("Access-Control-Allow-Headers", "Content-Type");
        c.header("Access-Control-Max-Age", "600");
      }

      if (c.req.method === "OPTIONS") return c.body(null, 204);

      await next();
    });
  }

  // Errors never leak internals: no stack traces, no provider URLs, no secrets.
  // The response stays generic; the server log gets the redacted cause, since
  // a log with only the error's class name cannot say what actually failed.
  app.onError((error, c) => {
    console.error(JSON.stringify({ event: "request_failed", path: c.req.path, error: describeError(error) }));
    return c.json(errorBody("internal_error"), 500);
  });

  const staqIndexStatus = async () => {
    if (config.indexAddress === undefined) return { index: null, ok: true };
    const pool = await adapter.staqIndexPool(config.indexAddress, config.indexSalt);
    return isSkip(pool)
      ? { index: config.indexAddress, ok: false, problem: pool.detail }
      : { index: config.indexAddress, ok: true };
  };

  /**
   * Health. Reports the addresses and custody model this process actually
   * loaded, so a misconfigured deployment is visible rather than silent.
   */
  app.get("/v1/health", async (c) => {
    const [pinned, stocks] = await Promise.all([adapter.verifyPinnedAddresses(), staqIndexStatus()]);
    return c.json(
      encode({
        status: pinned.ok && stocks.ok ? "ok" : "degraded",
        ...publicConfig(config, signingAvailable),
        pinnedAddresses: pinned,
        stocks,
      })
    );
  });

  /** A single-use challenge for a rule change. */
  app.post("/v1/auth/nonce", async (c) => {
    const body = await c.req.json().catch(() => undefined);
    const parsed = nonceSchema.safeParse(body);
    if (!parsed.success) return c.json(errorBody("invalid_request", explainInvalid(parsed.error)), 400);

    const wallet = getAddress(parsed.data.wallet);
    const nonce = await repos.issueNonce(wallet);
    const current = await repos.latestRule(wallet);

    // The exact message the wallet should sign is returned with the nonce, so
    // the agent never has to assemble the format itself and get it subtly wrong.
    // It starts from the wallet's current rule: a template that reset the rule
    // to a fixed default would make "change my rate" also silently drop a type
    // (send) or flip a paused rule back on.
    return c.json(
      encode({
        nonce,
        expiresInSeconds: 300,
        template: formatRuleMessage({
          wallet,
          rule: templateRule(current),
          nonce,
          issuedAt: new Date(),
        }),
      })
    );
  });

  /** The wallet's current rule and reserve. Public: all of it is on-chain anyway. */
  app.get("/v1/wallets/:addr", async (c) => {
    const addr = c.req.param("addr");
    if (!isAnyCaseAddress(addr)) return c.json(errorBody("invalid_request", URL_WALLET_PROBLEM), 400);

    const wallet = getAddress(addr);
    const [rule, reserve] = await Promise.all([
      repos.latestRule(wallet),
      repos.findReserve(wallet),
    ]);

    return c.json(
      encode({
        wallet,
        rule: rule ?? null,
        reserve: reserve
          ? {
              address: reserve.reserveAddress,
              custodyModel: reserve.custodyModel,
              chainId: reserve.chainId,
              // The address exists before the contract does: it is a CREATE2
              // prediction, and only an allocate() from the owner deploys the
              // clone. Saving is a plain transfer, so a reserve can hold real
              // money here while `deployed` is false, and every call to it
              // would succeed and do nothing. Published so that state is
              // visible rather than something a user discovers by claiming.
              deployed: await hasCode(adapter.client, reserve.reserveAddress),
            }
          : null,
      })
    );
  });

  /**
   * Create, change or disable a rule. The only authenticated write, and the
   * only state change a user can make through this API.
   */
  app.put("/v1/wallets/:addr/rule", async (c) => {
    const addr = c.req.param("addr");
    if (!isAnyCaseAddress(addr)) return c.json(errorBody("invalid_request", URL_WALLET_PROBLEM), 400);

    const body = await c.req.json().catch(() => undefined);
    const parsed = ruleSchema.safeParse(body);
    if (!parsed.success) return c.json(errorBody("invalid_request", explainInvalid(parsed.error)), 400);

    const wallet = getAddress(addr);
    const verified = await verifyRuleUpdate({
      client: adapter.client,
      pathWallet: wallet,
      message: parsed.data.message,
      signature: parsed.data.signature as Hex,
    });

    if (isSkip(verified)) {
      const status = verified.reason === "invalid_request" ? 401 : 400;
      return c.json(errorBody(verified.reason, verified.detail), status);
    }

    // The nonce is consumed in the same transaction that writes the rule, so a
    // replayed message cannot produce a second version.
    const written = await repos.insertRuleVersion({
      wallet,
      rule: verified.parsed.rule,
      nonce: verified.parsed.nonce,
      message: parsed.data.message,
      signature: parsed.data.signature as Hex,
    });

    if ("error" in written) return c.json(errorBody(written.error), 401);

    // Enabling STAQ is what gives the user a reserve address to record.
    const reserve = await ensureReserve(wallet);

    return c.json(
      encode({
        wallet,
        version: written.version,
        rule: verified.parsed.rule,
        reserve: reserve?.reserveAddress ?? null,
      })
    );
  });

  /**
   * The quote for one source transaction, with its destination attached.
   *
   * Shared by `/v1/quotes` and `/v1/wallets/:addr/saves`, so both answer the
   * same question the same way.
   */
  async function routedQuote(request: { wallet: Address; txHash: Hash; intent?: TxType }) {
    const decision = await quote(
      { ...request, chainId: adapter.chainId },
      {
        adapter,
        repos,
        minGasBufferWei: config.minGasBufferWei,
        maxPerTxUsdMicros: config.maxPerTxUsdMicros,
        resolveReserve: async (address) => (await ensureReserve(address))?.reserveAddress,
        isDeployed: (reserve) => hasCode(adapter.client, reserve),
        ...(config.indexAddress === undefined ? {} : {
              indexBuying: {
                index: config.indexAddress,
                ...(config.indexSalt === undefined ? {} : { salt: config.indexSalt }),
                chain: adapter,
              },
            }),
      }
    );

    if (decision.decision === "skip") return decision;

    const reserve = await ensureReserve(request.wallet);
    if (!reserve) {
      // A quote with no reserve has nowhere to go. Refusing is the difference
      // between "no save" and "a save to an address nobody controls".
      return { decision: "skip" as const, ref: decision.ref, reason: "no_rule", detail: "no reserve" };
    }

    return {
      ...decision,
      // The destination is the user's own registered reserve. The agent is
      // expected to compare this against the reserve address it derived on
      // chain and refuse if they differ: a compromised API that returns a
      // different address must not be able to redirect a save.
      to: reserve.reserveAddress as Address,
      reserveCustody: reserve.custodyModel,
    };
  }

  /**
   * The allocation decision for one source transaction.
   *
   * Unauthenticated and rate-limited: everything it returns is derivable from
   * public chain data plus the user's own rule, and it moves no funds. It is
   * also first-writer-wins per (chainId, txHash), which is what makes a repeat
   * request return the original decision instead of a fresh one.
   */
  app.post("/v1/quotes", async (c) => {
    const body = await c.req.json().catch(() => undefined);
    const parsed = quoteSchema.safeParse(body);
    if (!parsed.success) return c.json(errorBody("invalid_request", explainInvalid(parsed.error)), 400);
    if (parsed.data.chainId !== adapter.chainId) {
      return c.json(encode({ decision: "skip", reason: "unsupported_chain" }));
    }

    const decision = await routedQuote({
      wallet: getAddress(parsed.data.wallet),
      txHash: parsed.data.txHash as Hash,
      ...(parsed.data.intent === undefined ? {} : { intent: parsed.data.intent as TxType }),
    });
    return c.json(encode(decision));
  });

  /**
   * Quote one save and claim it, in one call.
   *
   * This is the hot path after every trade. The agent signs a `STAQ save v1`
   * message naming the source transaction, and gets back the decision and,
   * when it allocates, the claim. Exactly one claim per (chain, source
   * transaction) succeeds, so two workers handling the same trade cannot both
   * transfer: the loser gets `409 save_claimed`.
   *
   * It can only ever narrow what the agent does. The agent still checks every
   * field against its own records, and a refusal here costs at most one save.
   */
  app.post("/v1/wallets/:addr/saves", async (c) => {
    const addr = c.req.param("addr");
    if (!isAnyCaseAddress(addr)) return c.json(errorBody("invalid_request", URL_WALLET_PROBLEM), 400);

    const body = await c.req.json().catch(() => undefined);
    const parsed = saveSchema.safeParse(body);
    if (!parsed.success) return c.json(errorBody("invalid_request", explainInvalid(parsed.error)), 400);

    const wallet = getAddress(addr);
    const claim = await verifySaveClaim({
      client: adapter.client,
      pathWallet: wallet,
      message: parsed.data.message,
      signature: parsed.data.signature as Hex,
    });
    if (isSkip(claim)) return c.json(errorBody(claim.reason, claim.detail), 401);

    const outcome = await takeSave(
      {
        wallet,
        sourceTxHash: claim.sourceTxHash,
        claimant: claim.claimant,
        ...(parsed.data.intent === undefined ? {} : { intent: parsed.data.intent as TxType }),
      },
      { chainId: adapter.chainId, quote: routedQuote, claimSave: (input) => repos.claimSave(input) }
    );

    if (outcome.kind === "taken") return c.json(errorBody("save_claimed"), 409);
    if (outcome.kind === "skip") return c.json(encode(outcome.quote));
    return c.json(encode({ ...outcome.quote, claimed: true, claimant: claim.claimant }));
  });

  /**
   * Report a save's own transaction, so it counts as saved.
   *
   * Public, because it proves itself: the transfer is read from its receipt
   * and must have moved exactly the quoted amount of the quoted token from this
   * wallet into this wallet's reserve, after the trade, for a save this wallet
   * claimed. Nobody can make a save count that did not happen.
   */
  app.post("/v1/wallets/:addr/saves/confirm", async (c) => {
    const addr = c.req.param("addr");
    if (!isAnyCaseAddress(addr)) return c.json(errorBody("invalid_request", URL_WALLET_PROBLEM), 400);
    const body = await c.req.json().catch(() => undefined);
    const parsed = confirmSchema.safeParse(body);
    if (!parsed.success) return c.json(errorBody("invalid_request", explainInvalid(parsed.error)), 400);

    const wallet = getAddress(addr);
    const sourceTx = parsed.data.sourceTxHash as Hash;
    const quoted = await repos.findQuote(adapter.ref(sourceTx));
    const reserve = await repos.findReserve(wallet);
    if (
      !quoted ||
      quoted.decision !== "allocate" ||
      quoted.wallet.toLowerCase() !== wallet.toLowerCase() ||
      !quoted.token ||
      quoted.amount === undefined ||
      !reserve
    ) {
      return c.json(errorBody("no_allocation"), 409);
    }

    const saveTx = parsed.data.saveTxHash as Hash | undefined;
    const buyTx = parsed.data.buyTxHash as Hash | undefined;
    const receiptOf = async (hash: Hash | undefined) =>
      hash === undefined ? undefined : ((await adapter.client.getTransactionReceipt({ hash })) as unknown as SaveReceipt);

    let source;
    let allocate;
    let buy;
    try {
      [source, allocate, buy] = await Promise.all([
        adapter.client.getTransactionReceipt({ hash: sourceTx }),
        receiptOf(saveTx),
        receiptOf(buyTx),
      ]);
    } catch {
      return c.json(errorBody("receipt_unavailable"), 409);
    }

    const quotedBuy = quoted.stocks?.buy;
    const check = checkReportedSave(
      {
        token: quoted.token,
        amount: quoted.amount,
        allocUsdMicros: quoted.allocUsdMicros ?? quoted.amount,
        ...(quotedBuy === undefined
          ? {}
          : { buy: { index: quotedBuy.index, amountIn: quotedBuy.amountIn, minAmountOut: quotedBuy.minAmountOut } }),
      },
      {
        wallet,
        reserve: reserve.reserveAddress as Address,
        notBefore: source.blockNumber,
        ...(allocate === undefined ? {} : { allocate }),
        ...(buy === undefined ? {} : { buy }),
      }
    );
    if (!check.confirmed) return c.json(errorBody(check.error), 409);

    if (await adapter.refUsed(wallet, quoted.ref)) {
      await repos.claimSave({ chainId: adapter.chainId, sourceTx, wallet, claimant: SAVED_ON_CHAIN });
    }
    const recorded = await repos.confirmSave({
      chainId: adapter.chainId,
      sourceTx,
      wallet,
      ...(saveTx === undefined ? {} : { saveTx }),
      ...(buyTx !== undefined && (check.indexBought ?? 0n) > 0n ? { buyTx } : {}),
      usdMicros: check.savedUsdMicros,
      ...(check.indexBought === undefined ? {} : { indexBought: check.indexBought }),
    });
    if (!recorded) return c.json(errorBody("not_claimed"), 409);

    return c.json(
      encode({
        saved: true,
        usdMicros: check.savedUsdMicros,
        ...(check.indexBought === undefined ? {} : { indexBought: check.indexBought }),
      })
    );
  });

  /**
   * Recent trades that should have saved and have not, for the scheduled
   * catch-up. Public like the quote it is built from: it moves nothing, and
   * each entry is still claimed with the wallet's own signature before any
   * transfer.
   */
  app.get("/v1/wallets/:addr/pending", async (c) => {
    const addr = c.req.param("addr");
    if (!isAnyCaseAddress(addr)) return c.json(errorBody("invalid_request", URL_WALLET_PROBLEM), 400);
    const sinceRaw = c.req.query("since") ?? "0";
    if (!/^[0-9]{1,12}$/.test(sinceRaw)) return c.json(errorBody("invalid_request", "since"), 400);

    const wallet = getAddress(addr);
    const now = BigInt(Math.floor(Date.now() / 1000));
    let pending;
    try {
      pending = await findPending(
        { wallet, since: BigInt(sinceRaw), now },
        {
          recentTxs: (address, since) => chainRecentTxs(adapter.client as unknown as LogClient, address, since),
          ruleSince: (address) => repos.ruleSince(address),
          settled: (address, hashes) => repos.settledSources(adapter.chainId, address, hashes),
          quote: routedQuote,
          savedOnChain: (address, ref) => adapter.refUsed(address, ref),
          onQuoteError: (txHash, error) =>
            console.error(JSON.stringify({ event: "pending_quote_failed", txHash, name: (error as Error)?.name })),
        }
      );
    } catch {
      // The finder is unreachable. The next run will pick these trades up.
      return c.json(errorBody("history_unavailable"), 503);
    }

    return c.json(encode({ wallet, pending }));
  });

  /** Balances, position and history for a wallet's reserve. */
  app.get("/v1/wallets/:addr/summary", async (c) => {
    const addr = c.req.param("addr");
    if (!isAnyCaseAddress(addr)) return c.json(errorBody("invalid_request", URL_WALLET_PROBLEM), 400);

    const wallet = getAddress(addr);
    const reserve = await repos.findReserve(wallet);
    if (!reserve) return c.json(errorBody("not_found"), 404);

    const reserveAddress = reserve.reserveAddress as Address;
    const index = config.indexAddress;
    const [balances, quotes, saved, waitingForStocks, holding] = await Promise.all([
      adapter.balances(reserveAddress),
      repos.recentQuotes(wallet),
      repos.savedTotals(wallet),
      repos.waitingForStocks(wallet),
      index === undefined ? undefined : adapter.indexHolding(index, reserveAddress),
    ]);

    // What is actually in a vault, read from the vault itself. Balances above
    // are what sits in the reserve, and money in the reserve is by definition
    // not in a vault, so it is never reported as earning.
    const deposited: { vault: Address; token: Address; shares: bigint; assets: bigint }[] = [];
    for (const token of balances.keys()) {
      const vault = vaultFor(token as Address);
      if (isSkip(vault)) continue;
      const position = await readPosition(
        adapter.client as unknown as VaultReadClient,
        vault.address,
        reserveAddress
      );
      if (!isSkip(position) && position.shares > 0n) {
        deposited.push({
          vault: vault.address,
          token: token as Address,
          shares: position.shares,
          assets: position.assets,
        });
      }
    }

    const isUsdc = (token: string) => token.toLowerCase() === TOKENS.USDC.address.toLowerCase();
    const usdcHeld =
      [...balances.entries()].reduce((sum, [token, amount]) => (isUsdc(token) ? sum + amount : sum), 0n) +
      deposited.reduce((sum, position) => (isUsdc(position.token) ? sum + position.assets : sum), 0n);
    const stocks = holding === undefined || isSkip(holding) ? undefined : { index, ...holding };
    const stocksValueUsdMicros = holding === undefined ? 0n : stocks?.valueUsdMicros;

    return c.json(
      encode({
        wallet,
        reserve: reserve.reserveAddress,
        custodyModel: reserve.custodyModel,
        buckets: savingsBuckets({
          usdcHeld,
          waitingForStocks,
          ...(stocksValueUsdMicros === undefined ? {} : { stocksValueUsdMicros }),
        }),
        ...(stocks === undefined ? {} : { stocks }),
        // Idle balances in the reserve. `earning` used to mean "this token has
        // a pinned vault", which agents read as "this money is earning" while
        // it sat idle with no shares. It is now false for every idle balance,
        // which is the truth; `canEarn` carries the old meaning (a deposit
        // into a vault is possible), so an agent can offer to put it to work.
        balances: [...balances.entries()].map(([token, amount]) => ({
          token,
          amount,
          earning: false,
          canEarn: !isSkip(vaultFor(token as Address)),
        })),
        // Money actually in a vault, valued by the vault's own previewRedeem.
        deposited,
        // Saves whose own transfer was verified on chain, and nothing else. A
        // quote that allocated is a save STAQ asked for, not one that happened,
        // so the sum of quotes is never reported as savings.
        lifetimeSavedUsdMicros: saved.usdMicros,
        allocations: quotes
          .filter((row) => row.decision === "allocate")
          .map((row) => ({
            ref: row.ref,
            token: row.token,
            amount: row.amount,
            usdMicros: row.allocUsdMicros,
            sourceTx: row.sourceTx,
            saved: saved.sources.has(row.sourceTx.toLowerCase()),
          })),
      })
    );
  });

  /**
   * Put idle savings to work in the pinned Morpho vault.
   *
   * Authorised by a signed message specific to this action, with a single-use
   * nonce consumed before anything is signed. Reusing the rule-change message
   * here would mean a signature collected to adjust a savings rate also
   * authorised moving money.
   */
  app.post("/v1/wallets/:addr/yield", async (c) => {
    const addr = c.req.param("addr");
    if (!isAnyCaseAddress(addr)) return c.json(errorBody("invalid_request", URL_WALLET_PROBLEM), 400);

    const body = await c.req.json().catch(() => undefined);
    const parsed = reserveActionSchema.safeParse(body);
    if (!parsed.success) return c.json(errorBody("invalid_request", explainInvalid(parsed.error)), 400);

    const wallet = getAddress(addr);
    const authorized = await verifyActionMessage({
      client: adapter.client,
      pathWallet: wallet,
      kind: "yield",
      message: parsed.data.message,
      signature: parsed.data.signature as Hex,
    });
    if (isSkip(authorized)) return c.json(errorBody(authorized.reason, authorized.detail), 401);

    // Spend the nonce before acting, so a replay of this exact authorisation
    // cannot trigger a second deposit.
    const fresh = await repos.consumeNonce(authorized.nonce, wallet);
    if (!fresh) return c.json(errorBody("nonce_used_or_expired"), 401);

    const result = await reserveService.depositIdle({
      wallet,
      token: authorized.token,
      userRequested: true,
    });

    if (isSkip(result)) {
      return c.json(encode({ decision: "skip", reason: result.reason, detail: result.detail }));
    }
    return c.json(encode({ decision: "deposited", ...result }));
  });

  /**
   * Prepare a claim for the user's own wallet to execute.
   *
   * This endpoint signs nothing and moves nothing. Only the reserve's owner can
   * withdraw, so the response is calldata for the agent to execute with the
   * user's wallet. The contract pays `owner()` and takes no recipient argument,
   * so there is no field in this response that could redirect the money.
   */
  /**
   * The calls that deploy a reserve.
   *
   * Unauthenticated on purpose, and safe to be. Everything it returns is a
   * call the *user's own wallet* must send, and the hub derives the
   * destination from `msg.sender`, so no response from this service can point
   * the funds anywhere but the caller's own reserve. There is no secret here
   * and nothing to authorise: a stranger who asks for someone else's
   * activation steps learns only what the chain already tells them.
   */
  app.post("/v1/wallets/:addr/activate", async (c) => {
    const addr = c.req.param("addr");
    if (!isAnyCaseAddress(addr)) return c.json(errorBody("invalid_request", URL_WALLET_PROBLEM), 400);

    const body = await c.req.json().catch(() => undefined);
    const parsed = activateSchema.safeParse(body ?? {});
    if (!parsed.success) return c.json(errorBody("invalid_request", explainInvalid(parsed.error)), 400);

    const wallet = getAddress(addr);
    const result = await reserveService.prepareActivation({
      wallet,
      token: getAddress(parsed.data.token),
    });

    if (isSkip(result)) {
      return c.json(encode({ decision: "skip", reason: result.reason, detail: result.detail }));
    }

    return c.json(
      encode({
        decision: "execute",
        hub: adapter.hub ?? null,
        reserve: result.reserve,
        steps: result.steps,
      })
    );
  });

  let stocksView: { readonly until: number; readonly body: unknown } | undefined;

  app.get("/v1/stocks", async (c) => {
    if (config.indexAddress === undefined) return c.json({ index: null });
    const now = Date.now();
    if (stocksView !== undefined && stocksView.until > now) return c.json(stocksView.body);

    const checked = await adapter.staqIndexPool(config.indexAddress, config.indexSalt);
    if (isSkip(checked)) return c.json(errorBody("stocks_unavailable", checked.detail), 503);
    const composition = await adapter.indexComposition(config.indexAddress);
    if (isSkip(composition)) return c.json(errorBody("stocks_unavailable", composition.detail), 503);
    const view = encode(composition) as Record<string, unknown>;
    stocksView = { until: now + STOCKS_VIEW_FRESH_MS, body: { index: view.index, salt: config.indexSalt, ...view } };
    return c.json(stocksView.body);
  });

  app.post("/v1/wallets/:addr/stocks/convert", async (c) => {
    const addr = c.req.param("addr");
    if (!isAnyCaseAddress(addr)) return c.json(errorBody("invalid_request", URL_WALLET_PROBLEM), 400);
    const body = await c.req.json().catch(() => undefined);
    const parsed = convertSchema.safeParse(body);
    if (!parsed.success) return c.json(errorBody("invalid_request", explainInvalid(parsed.error)), 400);

    const answer = await planStocksConvert(
      {
        wallet: getAddress(addr),
        shares: BigInt(parsed.data.shares),
        ...(config.indexAddress === undefined ? {} : { index: config.indexAddress }),
      },
      adapter
    );
    return c.json(encode(answer));
  });

  app.post("/v1/wallets/:addr/claim", async (c) => {
    const addr = c.req.param("addr");
    if (!isAnyCaseAddress(addr)) return c.json(errorBody("invalid_request", URL_WALLET_PROBLEM), 400);

    const body = await c.req.json().catch(() => undefined);
    const parsed = reserveActionSchema.safeParse(body);
    if (!parsed.success) return c.json(errorBody("invalid_request", explainInvalid(parsed.error)), 400);

    const wallet = getAddress(addr);
    const authorized = await verifyActionMessage({
      client: adapter.client,
      pathWallet: wallet,
      kind: "claim",
      message: parsed.data.message,
      signature: parsed.data.signature as Hex,
    });
    if (isSkip(authorized)) return c.json(errorBody(authorized.reason, authorized.detail), 401);

    const fresh = await repos.consumeNonce(authorized.nonce, wallet);
    if (!fresh) return c.json(errorBody("nonce_used_or_expired"), 401);

    const instruction = await reserveService.prepareClaim({
      wallet,
      token: authorized.token,
    });

    if (isSkip(instruction)) {
      return c.json(
        encode({ decision: "skip", reason: instruction.reason, detail: instruction.detail })
      );
    }

    return c.json(encode({ decision: "execute", instruction }));
  });

  return app;
}
