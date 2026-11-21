import {
  decodeErrorResult,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  isAddressEqual,
  parseAbi,
  parseAbiParameters,
  toFunctionSelector,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { BPS_DENOMINATOR, skip, type BasisPoints, type Skip, type TokenBaseUnits } from "@staq/core";
import { BANKR_INDEX, TOKENS, UNISWAP_V4 } from "./addresses.ts";

export type IndexRouterClient = Pick<PublicClient, "readContract">;

export interface PoolKey {
  readonly currency0: Address;
  readonly currency1: Address;
  readonly fee: number;
  readonly tickSpacing: number;
  readonly hooks: Address;
}

export interface IndexBuyPool {
  readonly index: Address;
  readonly key: PoolKey;
  readonly zeroForOne: boolean;
}

export interface IndexBuyQuote {
  readonly amountOut: TokenBaseUnits;
  readonly gasLimit: bigint;
}

export interface IndexBuyOrder {
  readonly pool: IndexBuyPool;
  readonly amountIn: TokenBaseUnits;
  readonly minAmountOut: TokenBaseUnits;
  readonly recipient: Address;
  readonly deadline: bigint;
}

export interface IndexBuyCall {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
}

export interface BuyAllowance {
  readonly usdcToPermit2: TokenBaseUnits;
  readonly permit2ToRouter: TokenBaseUnits;
  readonly permit2ExpiresAt: number;
}

export const INDEX_BUY_SLIPPAGE_BPS = 100n;
export const INDEX_BUY_GAS_HEADROOM = 2n;
export const V4_SWAP_COMMAND: Hex = "0x10";
export const INDEX_BUY_ACTIONS = { settle: 0x0b, swapExactInSingle: 0x06, take: 0x0e } as const;
const OPEN_DELTA = 0n;

const POOL_KEY_STRUCT = "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }";

const hookAbi = parseAbi([
  POOL_KEY_STRUCT,
  "function poolsOf(address vault) view returns (PoolKey stableKey, PoolKey wethKey)",
]);

const quoterAbi = parseAbi([
  POOL_KEY_STRUCT,
  "struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function quoteExactInputSingle(QuoteExactSingleParams params) view returns (uint256 amountOut, uint256 gasEstimate)",
]);

const routerAbi = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);

const erc20AllowanceAbi = parseAbi(["function allowance(address owner, address spender) view returns (uint256)"]);

const permit2AllowanceAbi = parseAbi([
  "function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);

const settleParams = parseAbiParameters("address currency, uint256 amount, bool payerIsUser");
const takeParams = parseAbiParameters("address currency, address recipient, uint256 amount");
const swapInput = parseAbiParameters("bytes actions, bytes[] params");
const exactInputSingleParams = parseAbiParameters([
  POOL_KEY_STRUCT,
  "struct ExactInputSingleParams { PoolKey poolKey; bool zeroForOne; uint128 amountIn; uint128 amountOutMinimum; bytes hookData; }",
  "ExactInputSingleParams params",
]);

const BUY_REFUSALS = parseAbi([
  "error BuyTooSmall()",
  "error BuysPaused()",
  "error MintNotOpen()",
  "error PassInvalid()",
  "error PriceStale(address asset)",
  "error PriceUnavailable(address asset)",
  "error ComponentStatus(address token, uint8 status)",
  "error ComponentNotBuyable(address token)",
  "error LegBelowMinimum(address token, uint256 out, uint256 minOut)",
  "error LegOutOfBand(address token, uint256 valueInUsdE18, uint256 valueOutUsdE18)",
  "error MispricedComponent(address token)",
  "error InsufficientPoolManagerFloat(address currency)",
  "error NoRoute(address token)",
  "error NoVenue(address token, address quote)",
  "error UnknownIndex(address vault)",
]);

const REFUSAL_SELECTORS = BUY_REFUSALS.map((item) =>
  toFunctionSelector(`${item.name}(${item.inputs.map((input) => input.type).join(",")})`).slice(2)
);

const ASSET_STATUSES = [
  "OK",
  "DISABLED",
  "TRANSFER_PAUSED",
  "HOLDER_BLOCKED",
  "ORACLE_PAUSED",
  "MULTIPLIER_PENDING",
  "MULTIPLIER_UNACKED",
] as const;

export async function readIndexBuyPool(client: IndexRouterClient, index: Address): Promise<IndexBuyPool | Skip> {
  let key: PoolKey;
  try {
    [key] = await client.readContract({ address: BANKR_INDEX.hook, abi: hookAbi, functionName: "poolsOf", args: [index] });
  } catch {
    return skip("unpriceable", "Bankr's hook has no pool for this index");
  }

  const usdc = TOKENS.USDC.address;
  const zeroForOne = isAddressEqual(key.currency0, usdc);
  const tradesUsdc = zeroForOne || isAddressEqual(key.currency1, usdc);
  const other = zeroForOne ? key.currency1 : key.currency0;
  if (!tradesUsdc || !isAddressEqual(other, index) || !isAddressEqual(key.hooks, BANKR_INDEX.hook)) {
    return skip("unpriceable", "the index's stable pool does not trade USDC for the index through Bankr's hook");
  }

  return { index, key, zeroForOne };
}

export async function quoteIndexBuy(
  client: IndexRouterClient,
  pool: IndexBuyPool,
  amountIn: TokenBaseUnits
): Promise<IndexBuyQuote | Skip> {
  try {
    const [amountOut, gasEstimate] = await client.readContract({
      address: UNISWAP_V4.quoter,
      abi: quoterAbi,
      functionName: "quoteExactInputSingle",
      args: [{ poolKey: pool.key, zeroForOne: pool.zeroForOne, exactAmount: amountIn, hookData: "0x" }],
    });
    return { amountOut, gasLimit: gasEstimate * INDEX_BUY_GAS_HEADROOM };
  } catch (error) {
    return skip("unpriceable", describeBuyRefusal(revertDataOf(error)));
  }
}

export function minimumIndexOut(
  quotedOut: TokenBaseUnits,
  slippageBps: BasisPoints = INDEX_BUY_SLIPPAGE_BPS
): TokenBaseUnits {
  return (quotedOut * (BPS_DENOMINATOR - slippageBps)) / BPS_DENOMINATOR;
}

export function encodeIndexBuy(order: IndexBuyOrder): IndexBuyCall {
  const actions = encodePacked(
    ["uint8", "uint8", "uint8"],
    [INDEX_BUY_ACTIONS.settle, INDEX_BUY_ACTIONS.swapExactInSingle, INDEX_BUY_ACTIONS.take]
  );
  const params = [
    encodeAbiParameters(settleParams, [TOKENS.USDC.address, order.amountIn, true]),
    encodeAbiParameters(exactInputSingleParams, [
      {
        poolKey: order.pool.key,
        zeroForOne: order.pool.zeroForOne,
        amountIn: order.amountIn,
        amountOutMinimum: order.minAmountOut,
        hookData: "0x",
      },
    ]),
    encodeAbiParameters(takeParams, [order.pool.index, order.recipient, OPEN_DELTA]),
  ];

  return {
    to: UNISWAP_V4.universalRouter,
    data: encodeFunctionData({
      abi: routerAbi,
      functionName: "execute",
      args: [V4_SWAP_COMMAND, [encodeAbiParameters(swapInput, [actions, params])], order.deadline],
    }),
    value: 0n,
  };
}

export async function readBuyAllowance(client: IndexRouterClient, wallet: Address): Promise<BuyAllowance | Skip> {
  try {
    const [usdcToPermit2, [permit2ToRouter, permit2ExpiresAt]] = await Promise.all([
      client.readContract({
        address: TOKENS.USDC.address,
        abi: erc20AllowanceAbi,
        functionName: "allowance",
        args: [wallet, UNISWAP_V4.permit2],
      }),
      client.readContract({
        address: UNISWAP_V4.permit2,
        abi: permit2AllowanceAbi,
        functionName: "allowance",
        args: [wallet, TOKENS.USDC.address, UNISWAP_V4.universalRouter],
      }),
    ]);
    return { usdcToPermit2, permit2ToRouter, permit2ExpiresAt };
  } catch {
    return skip("unpriceable", "the wallet's Permit2 allowances could not be read");
  }
}

export function allowanceCovers(allowance: BuyAllowance, amount: TokenBaseUnits, nowSeconds: number): boolean {
  return (
    allowance.usdcToPermit2 >= amount &&
    allowance.permit2ToRouter >= amount &&
    allowance.permit2ExpiresAt > nowSeconds
  );
}

export function describeBuyRefusal(data: Hex | undefined): string {
  if (data === undefined) return "the buy quote failed without a reason";

  const hex = data.slice(2).toLowerCase();
  for (let at = 0; at + 8 <= hex.length; at += 2) {
    if (!REFUSAL_SELECTORS.includes(hex.slice(at, at + 8))) continue;
    try {
      const { errorName, args } = decodeErrorResult({ abi: BUY_REFUSALS, data: `0x${hex.slice(at)}` });
      const shown = (args ?? []).map((arg, position) =>
        errorName === "ComponentStatus" && position === 1 ? (ASSET_STATUSES[Number(arg)] ?? String(arg)) : String(arg)
      );
      return `${errorName}(${shown.join(", ")})`;
    } catch {
      continue;
    }
  }

  return `the buy quote was refused (${data.slice(0, 10)})`;
}

function revertDataOf(error: unknown): Hex | undefined {
  for (let cause = error, depth = 0; cause !== undefined && cause !== null && depth < 16; depth++) {
    const found = revertField(cause);
    if (found !== undefined) return found;
    cause = (cause as { cause?: unknown }).cause;
  }
  return undefined;
}

function revertField(cause: unknown): Hex | undefined {
  const { raw, data } = cause as { raw?: unknown; data?: unknown };
  const value = typeof raw === "string" ? raw : data;
  return typeof value === "string" && /^0x[0-9a-fA-F]{8,}$/.test(value) ? (value as Hex) : undefined;
}
