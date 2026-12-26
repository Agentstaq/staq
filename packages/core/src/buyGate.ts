import { applyBasisPoints, BPS_DENOMINATOR } from "./money.ts";
import { splitOf } from "./rules.ts";
import { mostForStocks } from "./saveSplit.ts";
import {
  addressWord,
  encodeApprove,
  isRefusal,
  normalizeHex,
  parseIntegerString,
  refuse,
  SELECTORS,
  uintWord,
  type AcceptedSave,
  type AuthorizedRule,
  type DerivedReserve,
  type Refusal,
  type UntrustedIndexBuy,
} from "./gate.ts";

export const MAX_INDEX_BUY_SLIPPAGE_BPS = 100n;
export const MAX_INDEX_BUY_NAV_DISCOUNT_BPS = 500n;
export const MAX_INDEX_BUY_GAS = 10_000_000n;
export const MAX_INDEX_BUY_DEADLINE_AHEAD_SECONDS = 1_200n;
export const STOCKS_APPROVAL_SECONDS = 31_536_000n;
export const INDEX_BUY_CALL_WORDS = 36;

const V4_SWAP_COMMAND = "10";
const SETTLE_SWAP_TAKE = "0b060e";
const UINT48_LIMIT = 1n << 48n;
const UINT128_LIMIT = 1n << 128n;
const UINT160_LIMIT = 1n << 160n;
const UINT24_LIMIT = 1n << 24n;
const NAV_VALUE_SCALE = 10n ** 30n;

export interface IndexNav {
  readonly navPerShareE18: bigint;
  readonly complete: boolean;
}

export function meetsIndexNavFloor(amountIn: bigint, minAmountOut: bigint, navPerShareE18: bigint): boolean {
  return (
    minAmountOut * navPerShareE18 * BPS_DENOMINATOR >=
    amountIn * (BPS_DENOMINATOR - MAX_INDEX_BUY_NAV_DISCOUNT_BPS) * NAV_VALUE_SCALE
  );
}

export interface IndexPool {
  readonly index: string;
  readonly fee: number;
  readonly tickSpacing: number;
  readonly hooks: string;
}

export interface IndexPoolKey {
  readonly currency0: string;
  readonly currency1: string;
  readonly fee: number;
  readonly tickSpacing: number;
  readonly hooks: string;
}

export interface IndexReading {
  readonly index: string;
  readonly isBankrIndex: boolean;
  readonly launcher: string;
  readonly launchedAt: string;
  readonly stablePool: IndexPoolKey;
}

export interface StaqIndexAnchors {
  readonly usdc: string;
  readonly hook: string;
  readonly launcher: string;
}

export interface BuyRoute extends StaqIndexAnchors {
  readonly router: string;
}

export function checkStaqIndex(reading: IndexReading, anchors: StaqIndexAnchors): IndexPool | Refusal {
  if (!reading.isBankrIndex) return refuse("not_staq_index", "Bankr's index factory does not know this address");
  if (normalizeHex(reading.launcher) !== normalizeHex(anchors.launcher)) {
    return refuse("not_staq_index", "the reading asks about a launcher other than STAQ's wallet");
  }
  if (normalizeHex(reading.launchedAt) !== normalizeHex(reading.index)) {
    return refuse(
      "not_staq_index",
      `STAQ's wallet did not launch it: with this salt, STAQ's wallet's index would be ${normalizeHex(reading.launchedAt)}`
    );
  }
  const pool = reading.stablePool;
  if (normalizeHex(pool.hooks) !== normalizeHex(anchors.hook)) {
    return refuse("not_staq_index", "its pool does not go through Bankr's index hook");
  }
  const traded = [normalizeHex(pool.currency0), normalizeHex(pool.currency1)].sort();
  const wanted = [normalizeHex(anchors.usdc), normalizeHex(reading.index)].sort();
  if (traded[0] !== wanted[0] || traded[1] !== wanted[1]) {
    return refuse("not_staq_index", "its pool does not trade USDC for the index");
  }
  return {
    index: normalizeHex(reading.index),
    fee: pool.fee,
    tickSpacing: pool.tickSpacing,
    hooks: normalizeHex(pool.hooks),
  };
}

export interface IndexBuyOrder {
  readonly usdc: string;
  readonly pool: IndexPool;
  readonly amountIn: bigint;
  readonly minAmountOut: bigint;
  readonly recipient: string;
  readonly deadline: bigint;
}

function bytesWord(hex: string): string {
  return hex.toLowerCase().padEnd(64, "0");
}

function boundedWord(value: bigint, limit: bigint, name: string): string {
  if (value >= limit) throw new RangeError(`${name} does not fit its type`);
  return uintWord(value);
}

function usdcIsCurrency0(usdc: string, index: string): boolean {
  return BigInt(normalizeHex(usdc)) < BigInt(normalizeHex(index));
}

export function encodeIndexBuyCall(order: IndexBuyOrder): string {
  const usdcFirst = usdcIsCurrency0(order.usdc, order.pool.index);
  const [currency0, currency1] = usdcFirst ? [order.usdc, order.pool.index] : [order.pool.index, order.usdc];
  const amountIn = boundedWord(order.amountIn, UINT128_LIMIT, "amountIn");
  const words = [
    uintWord(0x60n),
    uintWord(0xa0n),
    uintWord(order.deadline),
    uintWord(1n),
    bytesWord(V4_SWAP_COMMAND),
    uintWord(1n),
    uintWord(0x20n),
    uintWord(0x380n),
    uintWord(0x40n),
    uintWord(0x80n),
    uintWord(3n),
    bytesWord(SETTLE_SWAP_TAKE),
    uintWord(3n),
    uintWord(0x60n),
    uintWord(0xe0n),
    uintWord(0x260n),
    uintWord(0x60n),
    addressWord(order.usdc),
    amountIn,
    uintWord(1n),
    uintWord(0x160n),
    uintWord(0x20n),
    addressWord(currency0),
    addressWord(currency1),
    boundedWord(BigInt(order.pool.fee), UINT24_LIMIT, "fee"),
    boundedWord(BigInt(order.pool.tickSpacing), UINT24_LIMIT >> 1n, "tickSpacing"),
    addressWord(order.pool.hooks),
    uintWord(usdcFirst ? 1n : 0n),
    amountIn,
    boundedWord(order.minAmountOut, UINT128_LIMIT, "minAmountOut"),
    uintWord(0x120n),
    uintWord(0n),
    uintWord(0x60n),
    addressWord(order.pool.index),
    addressWord(order.recipient),
    uintWord(0n),
  ];
  return `${SELECTORS.execute}${words.join("")}`;
}

export function encodePermit2Approve(token: string, spender: string, amount: bigint, expiration: bigint): string {
  return `${SELECTORS.permit2Approve}${addressWord(token)}${addressWord(spender)}${boundedWord(
    amount,
    UINT160_LIMIT,
    "amount"
  )}${boundedWord(expiration, UINT48_LIMIT, "expiration")}`;
}

export interface CheckIndexBuyInput {
  readonly buy: UntrustedIndexBuy;
  readonly accepted: AcceptedSave;
  readonly derived: DerivedReserve;
  readonly authorized: AuthorizedRule;
  readonly waitingInOwnRecords: bigint;
  readonly route: BuyRoute;
  readonly indexReading: IndexReading | undefined;
  readonly nowSeconds: bigint;
  readonly nav: IndexNav | undefined;
}

export interface AcceptedIndexBuy {
  readonly kind: "buy";
  readonly to: string;
  readonly data: string;
  readonly value: 0n;
  readonly gasLimit: bigint;
  readonly index: string;
  readonly amountIn: bigint;
  readonly minAmountOut: bigint;
  readonly allocateAfterBuy: bigint;
  readonly allocateIfNotBought: bigint;
}

export interface SkippedIndexBuy {
  readonly kind: "no_buy";
  readonly reason: "index_unreadable" | "nav_unavailable" | "below_nav_floor";
  readonly allocate: bigint;
}

function buyTerm(value: string, name: string): bigint | Refusal {
  return parseIntegerString(value) ?? refuse("buy_terms_invalid", `${name} is not a decimal integer`);
}

export function checkIndexBuy(input: CheckIndexBuyInput): AcceptedIndexBuy | SkippedIndexBuy | Refusal {
  const { buy, accepted, route } = input;

  const { stocksBps } = splitOf(input.authorized.rule);
  if (stocksBps === 0n) {
    return refuse("buy_not_in_rule", "the signed rule puts nothing into stocks");
  }
  if (input.waitingInOwnRecords < 0n) throw new RangeError("the waiting amount cannot be negative");
  const signedShare = applyBasisPoints(accepted.usdMicros, stocksBps);
  const most = mostForStocks(accepted.amountWithoutBuy, input.waitingInOwnRecords + signedShare);
  if (accepted.buyAmountIn > most) {
    return refuse("buy_exceeds_share", `the signed share and what waits allow ${most}, the buy is ${accepted.buyAmountIn}`);
  }
  if (input.indexReading === undefined) {
    return { kind: "no_buy", reason: "index_unreadable", allocate: accepted.amountWithoutBuy };
  }
  if (normalizeHex(buy.index) !== normalizeHex(input.indexReading.index)) {
    return refuse("index_mismatch", "the on-chain reading is not about the index the quote names");
  }
  const pool = checkStaqIndex(input.indexReading, route);
  if (isRefusal(pool)) return pool;
  if (normalizeHex(buy.to) !== normalizeHex(route.router)) {
    return refuse("calldata_unexpected", "the buy is not addressed to the pinned Universal Router");
  }
  if (buy.value !== "0") return refuse("value_not_zero", "the buy carries native value");

  const amountIn = parseIntegerString(buy.amountIn);
  if (amountIn === undefined || amountIn === 0n || amountIn !== accepted.buyAmountIn) {
    return refuse("amount_inconsistent", "the buy is not the amount the save was checked with");
  }

  const quotedOut = buyTerm(buy.quotedOut, "quotedOut");
  if (typeof quotedOut !== "bigint") return quotedOut;
  const minAmountOut = buyTerm(buy.minAmountOut, "minAmountOut");
  if (typeof minAmountOut !== "bigint") return minAmountOut;
  const gasLimit = buyTerm(buy.gasLimit, "gasLimit");
  if (typeof gasLimit !== "bigint") return gasLimit;
  const deadline = buyTerm(buy.deadline, "deadline");
  if (typeof deadline !== "bigint") return deadline;

  if (quotedOut === 0n || minAmountOut === 0n || minAmountOut > quotedOut) {
    return refuse("buy_terms_invalid", "the minimum out is not within the quoted amount");
  }
  if (minAmountOut < (quotedOut * (BPS_DENOMINATOR - MAX_INDEX_BUY_SLIPPAGE_BPS)) / BPS_DENOMINATOR) {
    return refuse("buy_terms_invalid", "the minimum out is more than 1% below the quoted amount");
  }
  if (deadline <= input.nowSeconds) return refuse("buy_terms_invalid", "the buy's deadline has passed");
  if (deadline > input.nowSeconds + MAX_INDEX_BUY_DEADLINE_AHEAD_SECONDS) {
    return refuse("buy_terms_invalid", "the buy's deadline is further ahead than a fresh quote gives");
  }
  if (gasLimit === 0n || gasLimit > MAX_INDEX_BUY_GAS) {
    return refuse("buy_terms_invalid", `the gas limit is outside 1 to ${MAX_INDEX_BUY_GAS}`);
  }

  const expected = encodeIndexBuyCall({
    usdc: route.usdc,
    pool,
    amountIn,
    minAmountOut,
    recipient: input.derived.reserve,
    deadline,
  });
  if (normalizeHex(buy.data) !== expected) {
    return refuse("calldata_unexpected", "not the buy rebuilt from the checked pool and the derived reserve");
  }

  if (input.nav === undefined || !input.nav.complete) {
    return { kind: "no_buy", reason: "nav_unavailable", allocate: accepted.amountWithoutBuy };
  }
  if (!meetsIndexNavFloor(amountIn, minAmountOut, input.nav.navPerShareE18)) {
    return { kind: "no_buy", reason: "below_nav_floor", allocate: accepted.amountWithoutBuy };
  }

  return {
    kind: "buy",
    to: normalizeHex(route.router),
    data: expected,
    value: 0n,
    gasLimit,
    index: pool.index,
    amountIn,
    minAmountOut,
    allocateAfterBuy: accepted.amount,
    allocateIfNotBought: accepted.amountWithoutBuy,
  };
}

export interface StocksAllowances {
  readonly usdcToPermit2: bigint;
  readonly permit2ToRouter: bigint;
  readonly permit2ExpiresAt: bigint;
}

export interface StocksSetupInput {
  readonly allowances: StocksAllowances;
  readonly budget: bigint;
  readonly nowSeconds: bigint;
  readonly usdc: string;
  readonly permit2: string;
  readonly router: string;
}

export interface StocksSetupStep {
  readonly to: string;
  readonly data: string;
  readonly value: 0n;
}

export function planStocksSetup(input: StocksSetupInput): StocksSetupStep[] {
  const { allowances, budget, nowSeconds } = input;
  if (budget <= 0n) throw new RangeError("a stocks budget must be positive");

  const steps: StocksSetupStep[] = [];
  if (allowances.usdcToPermit2 < budget) {
    steps.push({ to: normalizeHex(input.usdc), data: encodeApprove(input.permit2, budget), value: 0n });
  }
  if (allowances.permit2ToRouter < budget || allowances.permit2ExpiresAt <= nowSeconds) {
    const renewed = nowSeconds + STOCKS_APPROVAL_SECONDS;
    const expiration = allowances.permit2ExpiresAt > renewed ? allowances.permit2ExpiresAt : renewed;
    steps.push({
      to: normalizeHex(input.permit2),
      data: encodePermit2Approve(input.usdc, input.router, budget, expiration),
      value: 0n,
    });
  }
  return steps;
}
