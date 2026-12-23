import { erc20Abi, parseAbi, type Address, type Hex } from "viem";
import { BASE_CHAIN_ID, UNISWAP_V4, computeActivationRef, staqHubAbi } from "@staq/chains";
import { BPS_DENOMINATOR, encodeApprove, encodePermit2Approve, encodeSave } from "@staq/core";
import { lossBps, referencePrice, tokensFor, usdcValue, type SwapClient } from "./price.ts";
import { bestQuote } from "./quote.ts";
import { ROUTER, encodeBuy, encodeSell, type Leg, type RouterCall } from "./router.ts";
import {
  APPROVAL_SECONDS,
  DEADLINE_SECONDS,
  HUB,
  MAX_PRICE_GAP_BPS,
  MAX_SAVE_BPS,
  MAX_SWAP_USDC,
  MIN_SWAP_USDC,
  SLIPPAGE_BPS,
  SWAP_TOKENS,
  USDC,
  swapFeeBps,
  type TokenSymbol,
  type TradedSymbol,
} from "./tokens.ts";

export type SaveChoice = { readonly bps: bigint } | { readonly usdc: bigint };
export type Amount = { readonly units: bigint } | { readonly usd: bigint } | "all";

export interface SwapRequest {
  readonly wallet: Address;
  readonly from: TokenSymbol;
  readonly to: TokenSymbol;
  readonly amount: Amount;
  readonly saving?: SaveChoice | undefined;
  readonly keepInSavings?: boolean | undefined;
  readonly atLeast?: bigint | undefined;
  readonly nowSeconds: bigint;
}

export interface SwapCall {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
  readonly purpose: "allow_exchange" | "allow_router" | "allow_opening" | "open_savings" | "swap";
}

export interface SwapPlan {
  readonly kind: "swap";
  readonly from: TokenSymbol;
  readonly to: TokenSymbol;
  readonly amountIn: bigint;
  readonly expectedOut: bigint;
  readonly minimumOut: bigint;
  readonly fee: bigint;
  readonly saved: bigint;
  readonly priceGapBps: bigint;
  readonly keptInSavings: boolean;
  readonly opensSavings: boolean;
  readonly reserve: Address;
  readonly calls: readonly SwapCall[];
}

export type RefusalReason =
  | "needs_usdc_side"
  | "too_small"
  | "too_big"
  | "low_balance"
  | "saving_too_big"
  | "only_stocks_in_savings"
  | "no_reference_price"
  | "stocks_price_stale"
  | "no_route"
  | "bad_price"
  | "price_moved";

export interface SwapRefusal {
  readonly kind: "refused";
  readonly reason: RefusalReason;
  readonly detail?: string;
}

const OPENING_UNITS = 1n;
const LARGEST_ROUTER_ALLOWANCE = (1n << 160n) - 1n;
const ETH_KEPT_FOR_GAS = 200_000_000_000_000n;
const permit2Abi = parseAbi([
  "function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);

const refuse = (reason: RefusalReason, detail?: string): SwapRefusal =>
  detail === undefined ? { kind: "refused", reason } : { kind: "refused", reason, detail };

const portion = (amount: bigint, bps: bigint): bigint => (amount * bps) / BPS_DENOMINATOR;

interface Holder {
  readonly wallet: Address;
  readonly reserve: Address;
  readonly open: boolean;
  readonly usdc: bigint;
}

export async function planSwap(client: SwapClient, request: SwapRequest): Promise<SwapPlan | SwapRefusal> {
  const { from, to } = request;
  if (from === to || (from !== "USDC" && to !== "USDC")) return refuse("needs_usdc_side");
  if (request.keepInSavings && to !== "DOZEN") return refuse("only_stocks_in_savings");
  if (request.saving !== undefined && "bps" in request.saving && request.saving.bps > MAX_SAVE_BPS) {
    return refuse("saving_too_big");
  }
  const holder = await readHolder(client, request.wallet);
  return from === "USDC"
    ? planBuy(client, request, to as TradedSymbol, holder)
    : planSell(client, request, from, holder);
}

async function planBuy(
  client: SwapClient,
  request: SwapRequest,
  token: TradedSymbol,
  holder: Holder
): Promise<SwapPlan | SwapRefusal> {
  const opensSavings = !holder.open && (savesSomething(request.saving) || request.keepInSavings === true);
  const spendable = opensSavings && holder.usdc > 0n ? holder.usdc - OPENING_UNITS : holder.usdc;
  const amountIn = request.amount === "all" ? spendable : "usd" in request.amount ? request.amount.usd : request.amount.units;
  const wrongSize = checkSize(amountIn);
  if (wrongSize) return wrongSize;
  if (spendable < amountIn) return refuse("low_balance");
  const saved = savedFrom(amountIn, atMostHalf(request.saving, amountIn));

  const fee = portion(amountIn, swapFeeBps(token));
  const spent = amountIn - fee - saved;
  const priced = await price(client, request, token, "buy", spent);
  if (priced.kind === "refused") return priced;

  if (request.atLeast !== undefined && priced.amountOut < request.atLeast) return refuse("price_moved");
  const minimumOut = larger(priced.amountOut - portion(priced.amountOut, SLIPPAGE_BPS), request.atLeast);
  const swap = encodeBuy({
    leg: priced.leg,
    amountIn: spent,
    minOut: minimumOut,
    fee,
    saving: { reserve: holder.reserve, usdc: saved },
    reportsToStaq: fee === 0n && saved === 0n && !request.keepInSavings,
    toEth: token === "ETH",
    deliverTo: request.keepInSavings ? holder.reserve : undefined,
    deadline: request.nowSeconds + DEADLINE_SECONDS,
  });
  return {
    kind: "swap",
    from: "USDC",
    to: token,
    amountIn,
    expectedOut: priced.amountOut,
    minimumOut,
    fee,
    saved,
    priceGapBps: priced.gapBps,
    keptInSavings: request.keepInSavings === true,
    opensSavings,
    reserve: holder.reserve,
    calls: await allCalls(client, holder, USDC, amountIn, opensSavings, swap, request.nowSeconds),
  };
}

async function planSell(
  client: SwapClient,
  request: SwapRequest,
  token: TradedSymbol,
  holder: Holder
): Promise<SwapPlan | SwapRefusal> {
  const [held, reference] = await Promise.all([balanceOf(client, token, holder.wallet), readReference(client, token, request)]);
  if (typeof reference !== "bigint") return reference;
  const spendable = token === "ETH" ? (held > ETH_KEPT_FOR_GAS ? held - ETH_KEPT_FOR_GAS : 0n) : held;
  const amountIn =
    request.amount === "all"
      ? spendable
      : "usd" in request.amount
        ? tokensFor(token, request.amount.usd, reference)
        : request.amount.units;
  if (amountIn === 0n || held < amountIn) return refuse("low_balance");
  const wrongSize = checkSize(usdcValue(token, amountIn, reference));
  if (wrongSize) return wrongSize;

  const priced = await price(client, request, token, "sell", amountIn, reference);
  if (priced.kind === "refused") return priced;
  const minOut = priced.amountOut - portion(priced.amountOut, SLIPPAGE_BPS);
  const feeBps = swapFeeBps(token);
  const opensSavings = !holder.open && savesSomething(request.saving) && holder.usdc >= OPENING_UNITS;
  const saving = holder.open || opensSavings ? atMostHalf(request.saving, minOut - portion(minOut, feeBps)) : undefined;
  const expected = proceeds(priced.amountOut, feeBps, saving);
  const worst = proceeds(minOut, feeBps, saving);
  if (request.atLeast !== undefined && expected.received < request.atLeast) return refuse("price_moved");
  const minimumOut = larger(worst.received, request.atLeast);

  const swap = encodeSell({
    leg: priced.leg,
    amountIn,
    minOut,
    minReceived: minimumOut,
    feeBps,
    saving: saving === undefined ? undefined : { reserve: holder.reserve, ...saving },
    reportsToStaq: feeBps === 0n && expected.saved === 0n,
    fromEth: token === "ETH",
    deadline: request.nowSeconds + DEADLINE_SECONDS,
  });
  return {
    kind: "swap",
    from: token,
    to: "USDC",
    amountIn,
    expectedOut: expected.received,
    minimumOut,
    fee: expected.fee,
    saved: expected.saved,
    priceGapBps: priced.gapBps,
    keptInSavings: false,
    opensSavings,
    reserve: holder.reserve,
    calls: await allCalls(
      client,
      holder,
      token === "ETH" ? undefined : SWAP_TOKENS[token].address,
      amountIn,
      opensSavings,
      swap,
      request.nowSeconds
    ),
  };
}

export function proceeds(usdc: bigint, feeBps: bigint, saving: SaveChoice | undefined) {
  const fee = portion(usdc, feeBps);
  const saved = savedFrom(usdc - fee, saving);
  return { fee, saved, received: usdc - fee - saved };
}

const larger = (amount: bigint, floor: bigint | undefined): bigint => (floor !== undefined && floor > amount ? floor : amount);

const savedFrom = (usdc: bigint, saving: SaveChoice | undefined): bigint =>
  saving === undefined ? 0n : "bps" in saving ? portion(usdc, saving.bps) : saving.usdc;

const atMostHalf = (saving: SaveChoice | undefined, usdc: bigint): SaveChoice | undefined =>
  saving !== undefined && "usdc" in saving && saving.usdc > portion(usdc, MAX_SAVE_BPS)
    ? { usdc: portion(usdc, MAX_SAVE_BPS) }
    : saving;

const savesSomething = (saving: SaveChoice | undefined): boolean =>
  saving !== undefined && ("bps" in saving ? saving.bps : saving.usdc) > 0n;

const checkSize = (usdc: bigint): SwapRefusal | undefined =>
  usdc < MIN_SWAP_USDC ? refuse("too_small") : usdc > MAX_SWAP_USDC ? refuse("too_big") : undefined;

async function readReference(client: SwapClient, token: TradedSymbol, request: SwapRequest): Promise<bigint | SwapRefusal> {
  const found = await referencePrice(client, token, request.nowSeconds);
  return found ?? refuse(token === "DOZEN" ? "stocks_price_stale" : "no_reference_price");
}

interface Priced {
  readonly kind: "priced";
  readonly leg: Leg;
  readonly amountOut: bigint;
  readonly gapBps: bigint;
}

async function price(
  client: SwapClient,
  request: SwapRequest,
  token: TradedSymbol,
  side: "buy" | "sell",
  amountIn: bigint,
  known?: bigint
): Promise<Priced | SwapRefusal> {
  const [reference, quote] = await Promise.all([
    known ?? readReference(client, token, request),
    bestQuote(client, token, side, amountIn),
  ]);
  if (typeof reference !== "bigint") return reference;
  if (typeof quote === "string") {
    if (quote.startsWith("BuyTooSmall")) return refuse("too_small", quote);
    return refuse(quote.startsWith("PriceStale") ? "stocks_price_stale" : "no_route", quote);
  }
  const [given, received] =
    side === "buy"
      ? [amountIn, usdcValue(token, quote.amountOut, reference)]
      : [usdcValue(token, amountIn, reference), quote.amountOut];
  const gapBps = lossBps(given, received);
  if (gapBps > MAX_PRICE_GAP_BPS) return refuse("bad_price", `${gapBps} basis points worse than the reference price`);
  return { kind: "priced", leg: quote.leg, amountOut: quote.amountOut, gapBps };
}

async function readHolder(client: SwapClient, wallet: Address): Promise<Holder> {
  const reserve = await client.readContract({ address: HUB, abi: staqHubAbi, functionName: "reserveOf", args: [wallet] });
  const [code, usdc] = await Promise.all([client.getCode({ address: reserve }), balanceOf(client, "USDC", wallet)]);
  return { wallet, reserve, open: code !== undefined && code !== "0x", usdc };
}

function balanceOf(client: SwapClient, token: TokenSymbol, wallet: Address): Promise<bigint> {
  if (token === "ETH") return client.getBalance({ address: wallet });
  return client.readContract({ address: SWAP_TOKENS[token].address, abi: erc20Abi, functionName: "balanceOf", args: [wallet] });
}

async function allCalls(
  client: SwapClient,
  holder: Holder,
  token: Address | undefined,
  amount: bigint,
  opensSavings: boolean,
  swap: RouterCall,
  nowSeconds: bigint
): Promise<SwapCall[]> {
  const [approvals, opening] = await Promise.all([
    token === undefined ? [] : approvalCalls(client, holder.wallet, token, amount, nowSeconds),
    opensSavings ? openingCalls(client, holder.wallet) : [],
  ]);
  return [...approvals, ...opening, { ...swap, purpose: "swap" }];
}

async function approvalCalls(
  client: SwapClient,
  wallet: Address,
  token: Address,
  amount: bigint,
  nowSeconds: bigint
): Promise<SwapCall[]> {
  const { permit2 } = UNISWAP_V4;
  const [allowed, [routerAllowed, expiresAt]] = await Promise.all([
    client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [wallet, permit2] }),
    client.readContract({ address: permit2, abi: permit2Abi, functionName: "allowance", args: [wallet, token, ROUTER] }),
  ]);
  const lasts = nowSeconds + APPROVAL_SECONDS;
  const live = BigInt(expiresAt) > nowSeconds ? routerAllowed : 0n;
  const usable = routerAllowed >= amount && BigInt(expiresAt) >= nowSeconds + DEADLINE_SECONDS;
  const addsUp = live + amount <= LARGEST_ROUTER_ALLOWANCE;
  const wanted = addsUp ? live + amount : LARGEST_ROUTER_ALLOWANCE;
  const expiration = live > 0n && BigInt(expiresAt) > lasts ? BigInt(expiresAt) : lasts;
  const needed = usable || !addsUp ? amount : wanted;
  return [
    ...(allowed >= needed
      ? []
      : [{ to: token, data: encodeApprove(permit2, needed) as Hex, value: 0n, purpose: "allow_exchange" as const }]),
    ...(usable
      ? []
      : [
          {
            to: permit2,
            data: encodePermit2Approve(token, ROUTER, wanted, expiration) as Hex,
            value: 0n,
            purpose: "allow_router" as const,
          },
        ]),
  ];
}

async function openingCalls(client: SwapClient, wallet: Address): Promise<SwapCall[]> {
  const budget = await client.readContract({ address: USDC, abi: erc20Abi, functionName: "allowance", args: [wallet, HUB] });
  return [
    ...(budget >= OPENING_UNITS
      ? []
      : [{ to: USDC, data: encodeApprove(HUB, OPENING_UNITS) as Hex, value: 0n, purpose: "allow_opening" as const }]),
    {
      to: HUB,
      data: encodeSave(USDC, OPENING_UNITS, computeActivationRef(BASE_CHAIN_ID, wallet)) as Hex,
      value: 0n,
      purpose: "open_savings",
    },
  ];
}
