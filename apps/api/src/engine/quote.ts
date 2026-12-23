import { isAddressEqual, type Address, type Hash } from "viem";
import {
  evaluateRule,
  isSkip,
  selectAsset,
  skip,
  splitOf,
  type AssetCandidate,
  type Skip,
  type TxType,
  type UsdMicros,
} from "@staq/core";
import { classify, TOKENS, type VerifiedTx } from "@staq/chains";
import type { AssetSpec } from "@staq/core";
import type { QuoteRow, StoredRule } from "../db/repos.ts";
import { RETRYABLE_SKIPS } from "./retryable.ts";
import { planSave, type IndexBuying, type StocksPlan } from "./stocks.ts";

/**
 * The allocation pipeline.
 *
 * Eight steps, each returning a typed value or a typed skip, in a fixed order.
 * Nothing here decides *where* money goes: the destination is the user's own
 * registered reserve, looked up separately. This decides only whether to save
 * and how much, and records why.
 */

export interface QuoteRequest {
  readonly wallet: Address;
  readonly txHash: Hash;
  readonly chainId: number;
  readonly intent?: TxType;
}

export interface AllocateDecision {
  readonly decision: "allocate";
  readonly ref: Hash;
  readonly token: Address;
  readonly amount: bigint;
  readonly valueUsdMicros: UsdMicros;
  readonly allocUsdMicros: UsdMicros;
  readonly txType: TxType;
  readonly priceSources: string[];
  readonly ruleVersion: number;
  readonly stocks?: StocksPlan;
}

export interface SkipDecision {
  readonly decision: "skip";
  readonly ref: Hash;
  readonly reason: string;
  readonly detail?: string;
}

export type QuoteDecision = AllocateDecision | SkipDecision;

/**
 * What the pipeline needs from a chain, expressed structurally.
 *
 * `BaseAdapter` satisfies this. Depending on the interface rather than the
 * class is what lets the pipeline be tested against fixed prices and balances,
 * which is the only way to pin down rounding and asset-selection behaviour
 * without a live RPC.
 */
export interface QuoteAdapter {
  readonly chainId: number;
  /** Everything a reserve can hold, for balances and reporting. */
  readonly assets: readonly AssetSpec[];
  /** The narrower list a save may be funded from: stablecoins only. */
  readonly fundingAssets: readonly AssetSpec[];
  ref(txHash: Hash): Hash;
  verifySourceTx(
    wallet: Address,
    txHash: Hash,
    extraStaqAddresses?: readonly Address[]
  ): Promise<VerifiedTx | Skip>;
  valueTrade(tx: VerifiedTx, oracle: QuoteOracle): Promise<UsdMicros | Skip>;
  balances(wallet: Address): Promise<Map<Address, bigint>>;
  oracleAt(nowSeconds: bigint): QuoteOracle;
}

export interface QuoteOracle {
  usdValueOf(token: Address, amount: bigint): Promise<UsdMicros | Skip>;
  amountFor(token: Address, usdMicros: UsdMicros): Promise<bigint | Skip>;
  sources(): string[];
}

export interface QuoteRepos {
  findQuote(ref: Hash): Promise<QuoteRow | undefined>;
  latestRule(wallet: Address): Promise<StoredRule | undefined>;
  upsertQuote(row: QuoteRow): Promise<QuoteRow>;
  waitingForStocks?(wallet: Address): Promise<bigint>;
}

export interface QuoteDeps {
  readonly adapter: QuoteAdapter;
  readonly repos: QuoteRepos;
  /** The caller's reserve, so the recursion guard can recognise STAQ's own moves. */
  readonly resolveReserve?: (wallet: Address) => Promise<Address | undefined>;
  /** Whether a contract exists at the reserve. A save only goes into one that does. */
  readonly isDeployed?: (reserve: Address) => Promise<boolean>;
  readonly minGasBufferWei: bigint;
  readonly maxPerTxUsdMicros: bigint;
  readonly now?: () => bigint;
  readonly indexBuying?: IndexBuying;
}

export async function quote(
  request: QuoteRequest,
  deps: QuoteDeps
): Promise<QuoteDecision> {
  const ref = deps.adapter.ref(request.txHash);

  const existing = await deps.repos.findQuote(ref);
  if (existing) {
    const ownQuote = existing.wallet.toLowerCase() === request.wallet.toLowerCase();
    if (!ownQuote && existing.decision === "allocate") {
      return asSkip(ref, skip("not_wallet_tx", "quoted for another wallet"));
    }
    if (ownQuote && !isRetryable(existing)) return fromRow(existing);
  }

  const decision = await compute(request, deps, ref);
  const stored = await persist(decision, request, deps, ref);
  const storedForCaller = stored.wallet.toLowerCase() === request.wallet.toLowerCase();
  return storedForCaller && stored.decision === "allocate" ? fromRow(stored) : decision;
}

function isRetryable(row: QuoteRow): boolean {
  return row.decision === "skip" && row.skipReason !== undefined && RETRYABLE_SKIPS.includes(row.skipReason);
}

async function compute(
  request: QuoteRequest,
  deps: QuoteDeps,
  ref: Hash
): Promise<QuoteDecision> {
  // Step 1: the rule, as the user signed it.
  const rule = await deps.repos.latestRule(request.wallet);
  if (!rule) return asSkip(ref, skip("no_rule"));
  if (!rule.enabled) return asSkip(ref, skip("disabled"));

  if (request.chainId !== deps.adapter.chainId) return asSkip(ref, skip("unsupported_chain"));

  // Step 2: verify the source transaction from its receipt.
  //
  // The user's own reserve joins the STAQ address list here: a transfer into it
  // is a save, not a trade, and counting it as a trade would have every save
  // trigger another one.
  const reserve = await deps.resolveReserve?.(request.wallet);

  // The only way out of a reserve is a call on its contract, and a plain
  // transfer does not deploy one. Saving waits for activation, so nobody
  // accumulates savings behind a contract they cannot yet reach.
  if (reserve && deps.isDeployed && !(await deps.isDeployed(reserve))) {
    return asSkip(ref, skip("not_deployed", "activate the reserve before saving into it"));
  }

  const verified = await deps.adapter.verifySourceTx(
    request.wallet,
    request.txHash,
    reserve ? [reserve] : []
  );
  if (isSkip(verified)) return asSkip(ref, verified);

  // Step 3: classify from what actually moved on chain.
  const stables = [TOKENS.USDC.address, TOKENS.USDT.address];
  const txType = classify(verified, stables, request.intent);
  if (isSkip(txType)) return asSkip(ref, txType);

  // Step 4: value the trade, gas excluded, at a price we can stand behind.
  // Integer seconds. Dividing as bigint keeps it exact and keeps a float out of
  // a file where every other number is money.
  const nowSeconds = deps.now?.() ?? BigInt(Date.now()) / 1_000n;
  const oracle = deps.adapter.oracleAt(nowSeconds);
  const value = await deps.adapter.valueTrade(verified, oracle);
  if (isSkip(value)) return asSkip(ref, value);

  // Step 5: apply the rule.
  const allocation = evaluateRule(rule, txType, value);
  if (isSkip(allocation)) return asSkip(ref, allocation);

  // A save may never exceed the trade that triggered it, and never exceed the
  // configured ceiling, whatever the stored rule says.
  if (allocation > value) return asSkip(ref, skip("rule_out_of_bounds", "allocation exceeds trade value"));
  if (allocation > deps.maxPerTxUsdMicros) {
    return asSkip(ref, skip("rule_out_of_bounds", "allocation exceeds the per-transaction cap"));
  }

  // Step 6 and 7: convert into each asset and take the first that covers it in
  // full, reading balances at the source transaction's block so the numbers
  // agree with each other.
  const balances = await deps.adapter.balances(request.wallet);
  const candidates: AssetCandidate[] = [];

  // Funding assets, not every asset a reserve can hold: a save is funded from
  // a stablecoin so that money set aside stays the amount that was set aside.
  for (const asset of deps.adapter.fundingAssets) {
    const address = asset.address as Address;
    const required = await oracle.amountFor(address, allocation);
    candidates.push({
      asset,
      balance: balances.get(address) ?? 0n,
      required: isSkip(required) ? 0n : required,
    });
  }

  const selected = selectAsset(candidates, deps.minGasBufferWei);
  if (isSkip(selected)) return asSkip(ref, selected);

  if (selected.amount <= 0n) return asSkip(ref, skip("dust", "converted amount rounds to zero"));

  const fundedInUsdc = isAddressEqual(selected.asset.address as Address, TOKENS.USDC.address);
  const plan = fundedInUsdc
    ? await planSave(
        {
          rule,
          wallet: request.wallet,
          ...(reserve === undefined ? {} : { reserve }),
          save: selected.amount,
          waitingForStocks:
            splitOf(rule).stocksBps > 0n ? ((await deps.repos.waitingForStocks?.(request.wallet)) ?? 0n) : 0n,
          nowSeconds,
        },
        deps.indexBuying
      )
    : { allocate: selected.amount };

  // Step 8: emit.
  return {
    decision: "allocate",
    ref,
    token: selected.asset.address as Address,
    amount: plan.allocate,
    valueUsdMicros: value,
    allocUsdMicros: allocation,
    txType,
    priceSources: oracle.sources(),
    ruleVersion: rule.version,
    ...(plan.stocks === undefined ? {} : { stocks: plan.stocks }),
  };
}

async function persist(
  decision: QuoteDecision,
  request: QuoteRequest,
  deps: QuoteDeps,
  ref: Hash
): Promise<QuoteRow> {
  const base = {
    ref,
    wallet: request.wallet,
    chainId: request.chainId,
    sourceTx: request.txHash,
  };

  const row: QuoteRow =
    decision.decision === "allocate"
      ? {
          ...base,
          decision: "allocate",
          ruleVersion: decision.ruleVersion,
          txType: decision.txType,
          valueUsdMicros: decision.valueUsdMicros,
          allocUsdMicros: decision.allocUsdMicros,
          token: decision.token,
          amount: decision.amount,
          priceSources: decision.priceSources,
          ...(decision.stocks === undefined ? {} : { stocks: decision.stocks }),
        }
      : { ...base, decision: "skip", skipReason: decision.reason };

  return deps.repos.upsertQuote(row);
}

function asSkip(ref: Hash, value: Skip): SkipDecision {
  return {
    decision: "skip",
    ref,
    reason: value.reason,
    ...(value.detail === undefined ? {} : { detail: value.detail }),
  };
}

function fromRow(row: QuoteRow): QuoteDecision {
  if (row.decision === "skip") {
    return { decision: "skip", ref: row.ref, reason: row.skipReason ?? "unknown" };
  }

  return {
    decision: "allocate",
    ref: row.ref,
    token: row.token!,
    amount: row.amount!,
    valueUsdMicros: row.valueUsdMicros ?? 0n,
    allocUsdMicros: row.allocUsdMicros ?? 0n,
    txType: row.txType ?? "buy",
    priceSources: row.priceSources ?? [],
    ruleVersion: row.ruleVersion ?? 0,
    ...(row.stocks === undefined ? {} : { stocks: row.stocks }),
  };
}

export { isAddressEqual };
