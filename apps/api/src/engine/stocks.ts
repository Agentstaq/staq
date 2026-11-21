import { getAddress, type Address, type Hex } from "viem";
import {
  BPS_DENOMINATOR,
  isSkip,
  MAX_INDEX_BUY_NAV_DISCOUNT_BPS,
  meetsIndexNavFloor,
  splitOf,
  splitSave,
  type IndexNav,
  type Rule,
  type Skip,
  type TokenBaseUnits,
} from "@staq/core";
import {
  allowanceCovers,
  encodeIndexBuy,
  minimumIndexOut,
  type BuyAllowance,
  type IndexBuyPool,
  type IndexBuyQuote,
} from "@staq/chains";

export const INDEX_BUY_DEADLINE_SECONDS = 900n;

export const NOT_BUYING_REASONS = [
  "no_index",
  "no_reserve",
  "below_minimum",
  "not_approved",
  "buy_refused",
  "index_unavailable",
] as const;
export type NotBuyingReason = (typeof NOT_BUYING_REASONS)[number];

export interface NotBuying {
  readonly reason: NotBuyingReason;
  readonly detail?: string;
  readonly minimumBuy?: TokenBaseUnits;
}

export interface IndexBuyDecision {
  readonly index: Address;
  readonly indexSalt: Hex;
  readonly amountIn: TokenBaseUnits;
  readonly quotedOut: TokenBaseUnits;
  readonly minAmountOut: TokenBaseUnits;
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
  readonly gasLimit: bigint;
  readonly deadline: bigint;
}

export interface StocksPlan {
  readonly shareOfSave: TokenBaseUnits;
  readonly waitingBefore: TokenBaseUnits;
  readonly waitingAfter: TokenBaseUnits;
  readonly buy?: IndexBuyDecision;
  readonly notBuying?: NotBuying;
}

export interface SavePlan {
  readonly allocate: TokenBaseUnits;
  readonly stocks?: StocksPlan;
}

export interface IndexChain {
  indexBuyMinimum(index: Address): Promise<TokenBaseUnits | Skip>;
  staqIndexPool(index: Address, salt: Hex): Promise<IndexBuyPool | Skip>;
  quoteIndexBuy(pool: IndexBuyPool, amountIn: TokenBaseUnits): Promise<IndexBuyQuote | Skip>;
  buyAllowance(wallet: Address): Promise<BuyAllowance | Skip>;
  indexNav(index: Address): Promise<IndexNav | Skip>;
}

const NAV_FLOOR_PERCENT = (BPS_DENOMINATOR - MAX_INDEX_BUY_NAV_DISCOUNT_BPS) / 100n;

export interface IndexBuying {
  readonly index: Address;
  readonly salt?: Hex;
  readonly chain: IndexChain;
}

export interface SavePlanInput {
  readonly rule: Rule;
  readonly wallet: Address;
  readonly reserve?: Address;
  readonly save: TokenBaseUnits;
  readonly waitingForStocks: TokenBaseUnits;
  readonly nowSeconds: bigint;
}

export async function planSave(input: SavePlanInput, buying?: IndexBuying): Promise<SavePlan> {
  const split = splitOf(input.rule);
  if (split.stocksBps === 0n) return { allocate: input.save };

  const unbought = { save: input.save, split, waitingForStocks: input.waitingForStocks };
  const allToUsdc = (notBuying: NotBuying): SavePlan => {
    const plan = splitSave(unbought);
    return {
      allocate: plan.allocate,
      stocks: {
        shareOfSave: plan.stocksShare,
        waitingBefore: input.waitingForStocks,
        waitingAfter: plan.waitingAfter,
        notBuying,
      },
    };
  };
  const because = (reason: NotBuyingReason, detail?: string): NotBuying =>
    detail === undefined ? { reason } : { reason, detail };

  if (!buying) return allToUsdc(because("no_index"));
  if (!input.reserve) return allToUsdc(because("no_reserve"));

  if (buying.salt === undefined) {
    return allToUsdc(because("index_unavailable", "the STAQ index's launch salt is not set (STAQ_INDEX_SALT)"));
  }
  const pool = await buying.chain.staqIndexPool(buying.index, buying.salt);
  if (isSkip(pool)) return allToUsdc(because("index_unavailable", pool.detail));

  const minimumBuy = await buying.chain.indexBuyMinimum(buying.index);
  if (isSkip(minimumBuy)) return allToUsdc(because("index_unavailable", minimumBuy.detail));

  const plan = splitSave({ ...unbought, buyMinimum: minimumBuy });
  if (plan.buy === 0n) return allToUsdc({ reason: "below_minimum", minimumBuy });

  const allowance = await buying.chain.buyAllowance(input.wallet);
  if (isSkip(allowance)) return allToUsdc(because("index_unavailable", allowance.detail));
  if (!allowanceCovers(allowance, plan.buy, Number(input.nowSeconds))) return allToUsdc(because("not_approved"));

  const quoted = await buying.chain.quoteIndexBuy(pool, plan.buy);
  if (isSkip(quoted)) return allToUsdc(because("buy_refused", quoted.detail));

  const minAmountOut = minimumIndexOut(quoted.amountOut);
  const nav = await buying.chain.indexNav(buying.index);
  if (isSkip(nav)) return allToUsdc(because("index_unavailable", nav.detail));
  if (!nav.complete) return allToUsdc(because("index_unavailable", "the index's NAV is incomplete"));
  if (!meetsIndexNavFloor(plan.buy, minAmountOut, nav.navPerShareE18)) {
    return allToUsdc(
      because("buy_refused", `the quoted minimum is worth less than ${NAV_FLOOR_PERCENT}% of the spend at the index's own NAV`)
    );
  }

  const deadline = input.nowSeconds + INDEX_BUY_DEADLINE_SECONDS;
  const call = encodeIndexBuy({ pool, amountIn: plan.buy, minAmountOut, recipient: input.reserve, deadline });

  return {
    allocate: plan.allocate,
    stocks: {
      shareOfSave: plan.stocksShare,
      waitingBefore: input.waitingForStocks,
      waitingAfter: plan.waitingAfter,
      buy: {
        index: buying.index,
        indexSalt: buying.salt,
        amountIn: plan.buy,
        quotedOut: quoted.amountOut,
        minAmountOut,
        to: call.to,
        data: call.data,
        value: call.value,
        gasLimit: quoted.gasLimit,
        deadline,
      },
    },
  };
}

export type StoredStocksPlan = Record<string, string | Record<string, string>>;

export function storeStocksPlan(plan: StocksPlan): StoredStocksPlan {
  const stored: StoredStocksPlan = {
    shareOfSave: plan.shareOfSave.toString(),
    waitingBefore: plan.waitingBefore.toString(),
    waitingAfter: plan.waitingAfter.toString(),
  };
  if (plan.buy) {
    stored.buy = Object.fromEntries(Object.entries(plan.buy).map(([key, value]) => [key, String(value)]));
  }
  if (plan.notBuying) {
    stored.notBuying = Object.fromEntries(Object.entries(plan.notBuying).map(([key, value]) => [key, String(value)]));
  }
  return stored;
}

export function readStocksPlan(stored: StoredStocksPlan): StocksPlan {
  const field = (record: Record<string, string>, key: string) => {
    const value = record[key];
    if (value === undefined) throw new Error(`stored stocks plan is missing ${key}`);
    return value;
  };
  const top = stored as Record<string, string>;
  const buy = stored.buy as Record<string, string> | undefined;
  const notBuying = stored.notBuying as Record<string, string> | undefined;

  return {
    shareOfSave: BigInt(field(top, "shareOfSave")),
    waitingBefore: BigInt(field(top, "waitingBefore")),
    waitingAfter: BigInt(field(top, "waitingAfter")),
    ...(buy === undefined
      ? {}
      : {
          buy: {
            index: getAddress(field(buy, "index")),
            indexSalt: field(buy, "indexSalt") as Hex,
            amountIn: BigInt(field(buy, "amountIn")),
            quotedOut: BigInt(field(buy, "quotedOut")),
            minAmountOut: BigInt(field(buy, "minAmountOut")),
            to: getAddress(field(buy, "to")),
            data: field(buy, "data") as Hex,
            value: BigInt(field(buy, "value")),
            gasLimit: BigInt(field(buy, "gasLimit")),
            deadline: BigInt(field(buy, "deadline")),
          },
        }),
    ...(notBuying === undefined
      ? {}
      : {
          notBuying: {
            reason: field(notBuying, "reason") as NotBuyingReason,
            ...(notBuying.detail === undefined ? {} : { detail: notBuying.detail }),
            ...(notBuying.minimumBuy === undefined ? {} : { minimumBuy: BigInt(notBuying.minimumBuy) }),
          },
        }),
  };
}

export interface SavingsBuckets {
  readonly savingsUsdMicros: bigint;
  readonly waitingUsdMicros: bigint;
  readonly stocksUsdMicros?: bigint;
}

export interface SavingsHeld {
  readonly usdcHeld: bigint;
  readonly waitingForStocks: bigint;
  readonly stocksValueUsdMicros?: bigint;
}

export function savingsBuckets(held: SavingsHeld): SavingsBuckets {
  const waiting = held.waitingForStocks < held.usdcHeld ? held.waitingForStocks : held.usdcHeld;
  return {
    savingsUsdMicros: held.usdcHeld - waiting,
    waitingUsdMicros: waiting,
    ...(held.stocksValueUsdMicros === undefined ? {} : { stocksUsdMicros: held.stocksValueUsdMicros }),
  };
}
