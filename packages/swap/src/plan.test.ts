import { strict as assert } from "node:assert";
import { test } from "node:test";
import { decodeAbiParameters, decodeFunctionData, erc20Abi, getAddress, parseAbi, parseAbiParameters, type Address, type Hex } from "viem";
import { UNISWAP_V4, encodeIndexBuy } from "@staq/chains";
import {
  COMMANDS,
  FEE_RECIPIENT,
  HUB,
  ROUTER,
  STOCKS_INDEX,
  SWAP_TOKENS,
  USDC,
  WETH,
  encodeBuy,
  encodeSell,
  lossBps,
  planSwap,
  priceAtTick,
  proceeds,
  routerAbi,
  type SwapClient,
  type SwapPlan,
  type SwapRequest,
} from "./index.ts";

const WALLET = getAddress("0x1111111111111111111111111111111111111111");
const RESERVE = getAddress("0x2222222222222222222222222222222222222222");
const CALLER = "0x0000000000000000000000000000000000000001";
const ROUTER_ITSELF = "0x0000000000000000000000000000000000000002";
const NOW = 1_800_000_000n;
const ETH_PRICE = 1_500n;
const dollars = (amount: number) => BigInt(Math.round(amount * 1e6));
const E18 = 10n ** 18n;

interface World {
  usdc?: bigint;
  eth?: bigint;
  open?: boolean;
  feedAge?: bigint;
  sequencerDown?: boolean;
  poolPrices?: readonly bigint[];
  toPermit2?: bigint;
  toRouter?: readonly [bigint, number, number];
  toHub?: bigint;
}

function clientOf(world: World): SwapClient {
  const pools = world.poolPrices ?? [ETH_PRICE, ETH_PRICE - 1n, ETH_PRICE - 2n];
  const reads: Record<string, (call: { address: Address; args: readonly unknown[] }) => unknown> = {
    reserveOf: () => RESERVE,
    balanceOf: () => world.usdc ?? dollars(10_000),
    latestRoundData: ({ address }) =>
      address === "0xBCF85224fc0756B9Fa45aA7892530B47e10b6433"
        ? [1n, world.sequencerDown ? 1n : 0n, NOW - 100_000n, NOW, 1n]
        : [1n, ETH_PRICE * 10n ** 8n, NOW, NOW - (world.feedAge ?? 60n), 1n],
    allowance: ({ address, args }) =>
      address === UNISWAP_V4.permit2
        ? (world.toRouter ?? [0n, 0, 0])
        : args[1] === HUB
          ? (world.toHub ?? 0n)
          : (world.toPermit2 ?? 0n),
  };
  return {
    readContract: async (call: { functionName: string; address: Address; args: readonly unknown[] }) => reads[call.functionName]!(call),
    multicall: async ({ contracts }: { contracts: { args: readonly [Hex, bigint] }[] }) =>
      contracts.map(({ args: [path, amountIn] }, index) => {
        const buys = path.toLowerCase().startsWith(USDC.toLowerCase());
        const poolPrice = pools[index] ?? 0n;
        if (poolPrice === 0n) return { status: "failure" };
        const out = buys ? (amountIn * 10n ** 12n) / poolPrice : (amountIn * poolPrice) / 10n ** 12n;
        return { status: "success", result: [out, [], [], 0n] };
      }),
    getCode: async () => (world.open === false ? undefined : "0x60"),
    getBalance: async () => world.eth ?? E18,
  } as unknown as SwapClient;
}

const ask = (world: World, request: Partial<SwapRequest>) =>
  planSwap(clientOf(world), { wallet: WALLET, from: "USDC", to: "ETH", amount: { usd: dollars(100) }, nowSeconds: NOW, ...request });

async function planned(world: World, request: Partial<SwapRequest> = {}): Promise<SwapPlan> {
  const plan = await ask(world, request);
  assert.equal(plan.kind, "swap", plan.kind === "refused" ? plan.reason : "");
  return plan as SwapPlan;
}

async function refusedFor(world: World, request: Partial<SwapRequest> = {}): Promise<string> {
  const plan = await ask(world, request);
  return plan.kind === "refused" ? plan.reason : "not refused";
}

const LAYOUTS: Record<number, { shape: string; recipient: number }> = {
  [COMMANDS.swapV3]: { shape: "address, uint256, uint256, bytes, bool", recipient: 0 },
  [COMMANDS.pullWithPermit2]: { shape: "address, address, uint160", recipient: 1 },
  [COMMANDS.sweep]: { shape: "address, address, uint256", recipient: 1 },
  [COMMANDS.transfer]: { shape: "address, address, uint256", recipient: 1 },
  [COMMANDS.payPortion]: { shape: "address, address, uint256", recipient: 1 },
  [COMMANDS.wrapEth]: { shape: "address, uint256", recipient: 0 },
  [COMMANDS.unwrapWeth]: { shape: "address, uint256", recipient: 0 },
};

function stepsOf(plan: SwapPlan) {
  const call = plan.calls.at(-1)!;
  assert.equal(call.to, ROUTER);
  const [commands, inputs, deadline] = decodeFunctionData({ abi: routerAbi, data: call.data }).args;
  assert.equal(deadline, NOW + 1_200n);
  return [...Buffer.from(commands.slice(2), "hex")].map((command, index) => {
    const layout = LAYOUTS[command];
    assert.ok(layout, `unexpected router command ${command}`);
    const fields = decodeAbiParameters(parseAbiParameters(layout.shape), inputs[index]!) as readonly unknown[];
    return { command, fields, recipient: fields[layout.recipient] as Address };
  });
}

test("a buy pays the fee, saves the slice and gives the rest to the wallet, in one call", async () => {
  const plan = await planned({}, { saving: { bps: 1_000n } });
  assert.deepEqual([plan.amountIn, plan.fee, plan.saved], [dollars(100), dollars(0.5), dollars(10)]);
  const steps = stepsOf(plan);
  assert.deepEqual(
    steps.map(({ command, recipient }) => [command, recipient]),
    [
      [COMMANDS.pullWithPermit2, FEE_RECIPIENT],
      [COMMANDS.pullWithPermit2, RESERVE],
      [COMMANDS.swapV3, ROUTER_ITSELF],
      [COMMANDS.unwrapWeth, CALLER],
    ]
  );
  assert.deepEqual([steps[0]!.fields[2], steps[1]!.fields[2], steps[2]!.fields[1]], [dollars(0.5), dollars(10), dollars(89.5)]);
  assert.equal(steps[3]!.fields[1], plan.minimumOut);
});

test("money only ever goes to the wallet, its own savings or the fee wallet", async () => {
  const allowed = new Set<string>([CALLER, ROUTER_ITSELF, FEE_RECIPIENT, RESERVE]);
  for (const request of [
    { from: "USDC", to: "ETH" },
    { from: "ETH", to: "USDC" },
  ] as const) {
    for (const saving of [undefined, { bps: 2_500n }, { usdc: dollars(5) }]) {
      for (const { recipient } of stepsOf(await planned({}, { ...request, saving }))) assert.ok(allowed.has(recipient), recipient);
    }
  }
});

test("a sell never leaves the wallet with less than the minimum it was shown", async () => {
  const plan = await planned({}, { from: "ETH", to: "USDC", amount: { units: E18 / 10n }, saving: { bps: 1_000n } });
  assert.equal(plan.calls.length, 1);
  assert.equal(plan.calls[0]!.value, E18 / 10n);
  const steps = stepsOf(plan);
  assert.deepEqual(steps.map((step) => step.command), [
    COMMANDS.wrapEth,
    COMMANDS.swapV3,
    COMMANDS.payPortion,
    COMMANDS.payPortion,
    COMMANDS.sweep,
  ]);
  assert.equal(steps[4]!.fields[2], plan.minimumOut);
  assert.equal(proceeds(steps[1]!.fields[2] as bigint, 50n, { bps: 1_000n }).received, plan.minimumOut);
});

test("the best pool is used, and the minimum is one percent under its quote", async () => {
  const plan = await planned({ poolPrices: [1_510n, 1_490n, 0n] });
  assert.equal(plan.expectedOut, (dollars(99.5) * 10n ** 12n) / 1_490n);
  assert.equal(plan.minimumOut, plan.expectedOut - plan.expectedOut / 100n);
});

test("a price more than 3% worse than the independent one is refused, in both directions", async () => {
  assert.equal(await refusedFor({ poolPrices: [1_560n] }), "bad_price");
  assert.equal(await refusedFor({ poolPrices: [1_440n] }, { from: "ETH", to: "USDC" }), "bad_price");
  assert.equal((await planned({ poolPrices: [1_530n] })).priceGapBps, 196n);
});

test("without a fresh independent price nothing is swapped", async () => {
  assert.equal(await refusedFor({ feedAge: 3_601n }), "no_reference_price");
  assert.equal(await refusedFor({ sequencerDown: true }), "no_reference_price");
});

test("the minimum the user agreed to is kept on chain, and a worse price asks again", async () => {
  for (const request of [{}, { from: "ETH", to: "USDC", amount: { units: E18 / 10n } }] as const) {
    const quoted = await planned({}, request);
    const agreed = quoted.expectedOut - 5n;
    const plan = await planned({}, { ...request, atLeast: agreed });
    assert.equal(plan.minimumOut, agreed);
    assert.equal(stepsOf(plan).at(-1)!.fields.at(-1), agreed);
    assert.equal(await refusedFor({}, { ...request, atLeast: quoted.expectedOut + 1n }), "price_moved");
  }
});

test("size, balance and pairs are held to their limits", async () => {
  assert.equal(await refusedFor({}, { amount: { usd: dollars(1_000.01) } }), "too_big");
  assert.equal(await refusedFor({}, { amount: { usd: dollars(0.99) } }), "too_small");
  assert.equal(await refusedFor({}, { from: "ETH", to: "USDC", amount: { units: E18 * 5n } }), "low_balance");
  assert.equal(await refusedFor({ usdc: dollars(99) }), "low_balance");
  assert.equal(await refusedFor({}, { from: "ETH", to: "cbBTC" }), "needs_usdc_side");
  assert.equal(await refusedFor({}, { from: "USDC", to: "USDC" }), "needs_usdc_side");
  assert.equal(await refusedFor({}, { keepInSavings: true }), "only_stocks_in_savings");
  assert.equal(await refusedFor({}, { saving: { bps: 5_001n } }), "saving_too_big");
});

test("selling all ETH keeps some for gas", async () => {
  const plan = await planned({ eth: E18 / 10n }, { from: "ETH", to: "USDC", amount: "all" });
  assert.equal(plan.amountIn, E18 / 10n - 200_000_000_000_000n);
});

const permit2Abi = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
const approvals = (plan: SwapPlan) => ({
  erc20: plan.calls
    .filter((call) => call.purpose === "allow_exchange")
    .map((call) => decodeFunctionData({ abi: erc20Abi, data: call.data }).args as readonly unknown[]),
  permit2: plan.calls
    .filter((call) => call.purpose === "allow_router")
    .map((call) => decodeFunctionData({ abi: permit2Abi, data: call.data }).args),
});

test("approvals are for the exact amount and run out in half an hour", async () => {
  const { erc20, permit2 } = approvals(await planned({}));
  assert.deepEqual(erc20, [[UNISWAP_V4.permit2, dollars(100)]]);
  assert.deepEqual(permit2, [[USDC, ROUTER, dollars(100), Number(NOW) + 1_800]]);
});

test("a live approval for stocks is added to, never lowered or shortened", async () => {
  const farOff = Number(NOW) + 30_000_000;
  const plan = await planned({ toPermit2: dollars(20), toRouter: [dollars(20), farOff, 0] });
  const { erc20, permit2 } = approvals(plan);
  assert.deepEqual(erc20, [[UNISWAP_V4.permit2, dollars(120)]]);
  assert.deepEqual(permit2, [[USDC, ROUTER, dollars(120), farOff]]);
});

test("approvals that already cover the swap are not asked for again", async () => {
  const plan = await planned({ toPermit2: dollars(100), toRouter: [dollars(100), Number(NOW) + 1_800, 0] });
  assert.deepEqual(plan.calls.map((call) => call.purpose), ["swap"]);
});

test("a first save opens the savings account before the money goes there", async () => {
  const plan = await planned({ open: false }, { saving: { bps: 1_000n } });
  assert.deepEqual(plan.calls.map((call) => call.purpose), [
    "allow_exchange",
    "allow_router",
    "allow_opening",
    "open_savings",
    "swap",
  ]);
  assert.equal((await planned({ open: false })).opensSavings, false);
});

test("a sell with no USDC to open the account saves nothing instead of sending money to an unopened one", async () => {
  const plan = await planned({ open: false, usdc: 0n }, { from: "ETH", to: "USDC", saving: { bps: 1_000n } });
  assert.equal(plan.saved, 0n);
  assert.ok(stepsOf(plan).every(({ recipient }) => recipient !== RESERVE));
});

test("a stocks buy is the same router call the save path already pins", () => {
  const pool = {
    index: STOCKS_INDEX,
    key: { currency0: STOCKS_INDEX, currency1: USDC, fee: 0, tickSpacing: 1, hooks: getAddress("0x2Fd0ba044Faa96A9d1B0f010C0Dac3F696aA2888") },
    zeroForOne: false,
  };
  const order = { amountIn: dollars(20), deadline: NOW };
  const ours = encodeBuy({ ...order, leg: { kind: "stocks", pool }, minOut: 5n, fee: 0n, toEth: false, deliverTo: RESERVE });
  const pinned = encodeIndexBuy({ ...order, pool, minAmountOut: 5n, recipient: RESERVE });
  assert.deepEqual(ours, { to: pinned.to, data: pinned.data, value: 0n });
});

test("price helpers agree with worked examples", () => {
  assert.equal(lossBps(100n, 97n), 300n);
  assert.equal(lossBps(100n, 105n), 0n);
  const bnkr = priceAtTick(1_507n * E18, -160_231);
  assert.ok(bnkr > 160_000_000_000_000n && bnkr < 170_000_000_000_000n, String(bnkr));
});

test("the token list holds only addresses that are different and known", () => {
  const addresses = Object.values(SWAP_TOKENS).map((token) => token.address);
  assert.equal(new Set(addresses).size, addresses.length);
  assert.ok(!addresses.includes(WETH));
});

test("half can be saved from a sell as well as from a buy", async () => {
  for (const request of [{}, { from: "ETH", to: "USDC", amount: { units: E18 / 10n } }] as const) {
    const plan = await planned({}, { ...request, saving: { bps: 5_000n } });
    assert.ok(plan.saved > 0n);
  }
});

test("a fixed save never stops a small swap: it shrinks to half of it", async () => {
  assert.equal((await planned({}, { amount: { usd: dollars(8) }, saving: { usdc: dollars(5) } })).saved, dollars(4));
  assert.equal((await planned({}, { amount: { usd: dollars(10) }, saving: { usdc: dollars(5) } })).saved, dollars(5));
  const sell = await planned({}, { from: "ETH", to: "USDC", amount: { usd: dollars(8) }, saving: { usdc: dollars(5) } });
  assert.ok(sell.saved > dollars(3.9) && sell.saved <= sell.minimumOut, String(sell.saved));
});

test("swapping all USDC leaves what opening the savings account takes", async () => {
  const world = { open: false, usdc: dollars(100) };
  assert.equal((await planned(world, { amount: "all", saving: { bps: 1_000n } })).amountIn, dollars(100) - 1n);
  assert.equal((await planned(world, { amount: "all" })).amountIn, dollars(100));
  assert.equal((await planned({ usdc: dollars(100) }, { amount: "all", saving: { bps: 1_000n } })).amountIn, dollars(100));
  assert.equal(await refusedFor({ open: false, usdc: 0n }, { amount: "all", saving: { bps: 1_000n } }), "too_small");
});

test("an unlimited router approval about to end is renewed as it was, without widening the token's own approval", async () => {
  const unlimited = (1n << 160n) - 1n;
  const soon = Number(NOW) + 600;
  const { erc20, permit2 } = approvals(await planned({ toRouter: [unlimited, soon, 0], toPermit2: 0n }));
  assert.deepEqual(erc20, [[UNISWAP_V4.permit2, dollars(100)]]);
  assert.deepEqual(permit2, [[USDC, ROUTER, unlimited, Number(NOW) + 1_800]]);
});

test("a stocks swap with no fee and no save still tells STAQ about itself", () => {
  const pool = {
    index: STOCKS_INDEX,
    key: { currency0: STOCKS_INDEX, currency1: USDC, fee: 0, tickSpacing: 1, hooks: getAddress("0x2Fd0ba044Faa96A9d1B0f010C0Dac3F696aA2888") },
    zeroForOne: false,
  };
  const order = { leg: { kind: "stocks", pool }, amountIn: dollars(20), minOut: 5n, deadline: NOW + 1_200n } as const;
  const commandsOf = (data: Hex) => Buffer.from(decodeFunctionData({ abi: routerAbi, data }).args[0].slice(2), "hex");
  const inputOf = (data: Hex, index: number) => decodeFunctionData({ abi: routerAbi, data }).args[1][index]!;

  const buy = encodeBuy({ ...order, fee: 0n, toEth: false, reportsToStaq: true }).data;
  assert.equal(commandsOf(buy)[0], COMMANDS.pullWithPermit2);
  assert.deepEqual(decodeAbiParameters(parseAbiParameters("address, address, uint160"), inputOf(buy, 0)), [USDC, FEE_RECIPIENT, 0n]);

  const sell = encodeSell({ ...order, minReceived: 5n, feeBps: 0n, fromEth: false, reportsToStaq: true }).data;
  assert.equal(commandsOf(sell)[1], COMMANDS.transfer);
  assert.deepEqual(decodeAbiParameters(parseAbiParameters("address, address, uint256"), inputOf(sell, 1)), [USDC, FEE_RECIPIENT, 0n]);
});
