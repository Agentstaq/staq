import {
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  numberToHex,
  parseAbi,
  parseAbiParameters,
  type Address,
  type Hex,
} from "viem";
import { INDEX_BUY_ACTIONS, UNISWAP_V4, type IndexBuyPool } from "@staq/chains";
import { FEE_RECIPIENT, USDC, type Hop } from "./tokens.ts";

export const ROUTER = UNISWAP_V4.universalRouter;
export const routerAbi = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);

export const COMMANDS = {
  swapV3: 0x00,
  pullWithPermit2: 0x02,
  sweep: 0x04,
  transfer: 0x05,
  payPortion: 0x06,
  wrapEth: 0x0b,
  unwrapWeth: 0x0c,
  swapV4: 0x10,
} as const;

const CALLER: Address = "0x0000000000000000000000000000000000000001";
const ROUTER_ITSELF: Address = "0x0000000000000000000000000000000000000002";

const swapV3Input = parseAbiParameters("address recipient, uint256 amountIn, uint256 minOut, bytes path, bool payerIsUser");
const pullInput = parseAbiParameters("address token, address recipient, uint160 amount");
const tokenRecipientAmount = parseAbiParameters("address token, address recipient, uint256 amount");
const recipientAmount = parseAbiParameters("address recipient, uint256 amount");

const POOL_KEY = "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }";
const v4Input = parseAbiParameters("bytes actions, bytes[] params");
const settleParams = parseAbiParameters("address currency, uint256 amount, bool payerIsUser");
const takeParams = parseAbiParameters("address currency, address recipient, uint256 amount");
const exactInParams = parseAbiParameters([
  POOL_KEY,
  "struct ExactIn { PoolKey poolKey; bool zeroForOne; uint128 amountIn; uint128 amountOutMinimum; bytes hookData; }",
  "ExactIn params",
]);
const WHATEVER_IS_OWED = 0n;

export type Leg =
  | { readonly kind: "pools"; readonly hopsFromUsdc: readonly Hop[] }
  | { readonly kind: "stocks"; readonly pool: IndexBuyPool };

interface Step {
  readonly command: number;
  readonly input: Hex;
}

export interface RouterCall {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
}

export type Saving = { readonly reserve: Address; readonly bps: bigint } | { readonly reserve: Address; readonly usdc: bigint };

export function pathOf(from: Address, hops: readonly Hop[]): Hex {
  return concatHex([from, ...hops.map((hop) => encodePacked(["uint24", "address"], [hop.fee, hop.to]))]);
}

export function reversed(from: Address, hops: readonly Hop[]): { from: Address; hops: Hop[] } {
  const stops = [from, ...hops.map((hop) => hop.to)];
  return {
    from: stops.at(-1) as Address,
    hops: hops.map((hop, index) => ({ fee: hop.fee, to: stops[index] as Address })).reverse(),
  };
}

interface Exchange {
  readonly leg: Leg;
  readonly side: "buy" | "sell";
  readonly recipient: Address;
  readonly amountIn: bigint;
  readonly minOut: bigint;
  readonly payerIsUser: boolean;
}

function exchange(order: Exchange): Step {
  const { leg } = order;
  return leg.kind === "pools" ? throughPools(order, leg.hopsFromUsdc) : throughIndex(order, leg.pool);
}

function throughPools(order: Exchange, hopsFromUsdc: readonly Hop[]): Step {
  const way = order.side === "buy" ? { from: USDC, hops: hopsFromUsdc } : reversed(USDC, hopsFromUsdc);
  return {
    command: COMMANDS.swapV3,
    input: encodeAbiParameters(swapV3Input, [
      order.recipient,
      order.amountIn,
      order.minOut,
      pathOf(way.from, way.hops),
      order.payerIsUser,
    ]),
  };
}

function throughIndex(order: Exchange, pool: IndexBuyPool): Step {
  const [pays, gets] = order.side === "buy" ? [USDC, pool.index] : [pool.index, USDC];
  const { settle, swapExactInSingle, take } = INDEX_BUY_ACTIONS;
  return {
    command: COMMANDS.swapV4,
    input: encodeAbiParameters(v4Input, [
      encodePacked(["uint8", "uint8", "uint8"], [settle, swapExactInSingle, take]),
      [
        encodeAbiParameters(settleParams, [pays, order.amountIn, order.payerIsUser]),
        encodeAbiParameters(exactInParams, [
          {
            poolKey: pool.key,
            zeroForOne: order.side === "buy" ? pool.zeroForOne : !pool.zeroForOne,
            amountIn: order.amountIn,
            amountOutMinimum: order.minOut,
            hookData: "0x",
          },
        ]),
        encodeAbiParameters(takeParams, [gets, order.recipient, WHATEVER_IS_OWED]),
      ],
    ]),
  };
}

const pullUsdc = (recipient: Address, amount: bigint): Step => ({
  command: COMMANDS.pullWithPermit2,
  input: encodeAbiParameters(pullInput, [USDC, recipient, amount]),
});

const payUsdc = (recipient: Address, amount: bigint): Step => ({
  command: COMMANDS.transfer,
  input: encodeAbiParameters(tokenRecipientAmount, [USDC, recipient, amount]),
});

const payPortion = (recipient: Address, bps: bigint): Step => ({
  command: COMMANDS.payPortion,
  input: encodeAbiParameters(tokenRecipientAmount, [USDC, recipient, bps]),
});

function execute(steps: readonly Step[], deadline: bigint, value = 0n): RouterCall {
  return {
    to: ROUTER,
    data: encodeFunctionData({
      abi: routerAbi,
      functionName: "execute",
      args: [
        concatHex(steps.map((step) => numberToHex(step.command, { size: 1 }))),
        steps.map((step) => step.input),
        deadline,
      ],
    }),
    value,
  };
}

const takenFirst = ({ fee, saving, reportsToStaq }: BuyOrder): Step[] => [
  ...(fee > 0n || reportsToStaq ? [pullUsdc(FEE_RECIPIENT, fee)] : []),
  ...(saving !== undefined && saving.usdc > 0n ? [pullUsdc(saving.reserve, saving.usdc)] : []),
];

export interface BuyOrder {
  readonly leg: Leg;
  readonly amountIn: bigint;
  readonly minOut: bigint;
  readonly fee: bigint;
  readonly saving?: { readonly reserve: Address; readonly usdc: bigint } | undefined;
  readonly reportsToStaq?: boolean | undefined;
  readonly toEth: boolean;
  readonly deliverTo?: Address | undefined;
  readonly deadline: bigint;
}

export function encodeBuy(order: BuyOrder): RouterCall {
  const { leg, amountIn, minOut } = order;
  const recipient = order.toEth ? ROUTER_ITSELF : (order.deliverTo ?? CALLER);
  return execute(
    [
      ...takenFirst(order),
      exchange({ leg, side: "buy", recipient, amountIn, minOut, payerIsUser: true }),
      ...(order.toEth ? [{ command: COMMANDS.unwrapWeth, input: encodeAbiParameters(recipientAmount, [CALLER, minOut]) }] : []),
    ],
    order.deadline
  );
}

export interface SellOrder {
  readonly leg: Leg;
  readonly amountIn: bigint;
  readonly minOut: bigint;
  readonly minReceived: bigint;
  readonly feeBps: bigint;
  readonly saving?: Saving | undefined;
  readonly reportsToStaq?: boolean | undefined;
  readonly fromEth: boolean;
  readonly deadline: bigint;
}

export function encodeSell(order: SellOrder): RouterCall {
  const { leg, amountIn, minOut, fromEth } = order;
  return execute(
    [
      ...(fromEth
        ? [{ command: COMMANDS.wrapEth, input: encodeAbiParameters(recipientAmount, [ROUTER_ITSELF, amountIn]) }]
        : []),
      exchange({ leg, side: "sell", recipient: ROUTER_ITSELF, amountIn, minOut, payerIsUser: !fromEth }),
      ...(order.feeBps > 0n ? [payPortion(FEE_RECIPIENT, order.feeBps)] : []),
      ...(order.reportsToStaq ? [payUsdc(FEE_RECIPIENT, 0n)] : []),
      ...savingFromProceeds(order.saving),
      { command: COMMANDS.sweep, input: encodeAbiParameters(tokenRecipientAmount, [USDC, CALLER, order.minReceived]) },
    ],
    order.deadline,
    fromEth ? amountIn : 0n
  );
}

function savingFromProceeds(saving: Saving | undefined): Step[] {
  if (saving === undefined) return [];
  if ("bps" in saving) return saving.bps > 0n ? [payPortion(saving.reserve, saving.bps)] : [];
  if (saving.usdc === 0n) return [];
  return [payUsdc(saving.reserve, saving.usdc)];
}
