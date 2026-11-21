import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  decodeAbiParameters,
  decodeFunctionData,
  encodeFunctionData,
  parseAbi,
  parseAbiParameters,
  type Address,
  type Hex,
} from "viem";
import { encodeIndexBuyCall, encodePermit2Approve, type Skip } from "@staq/core";
import { BANKR_INDEX, TOKENS, UNISWAP_V4 } from "./addresses.ts";
import {
  allowanceCovers,
  describeBuyRefusal,
  encodeIndexBuy,
  INDEX_BUY_GAS_HEADROOM,
  INDEX_BUY_SLIPPAGE_BPS,
  minimumIndexOut,
  quoteIndexBuy,
  readBuyAllowance,
  readIndexBuyPool,
  type IndexBuyPool,
  type IndexRouterClient,
} from "./indexRouter.ts";

const MAG7: Address = "0x4A2F6e708868d503fd6401c24Dd13Bb44136591f";
const BNKRMAX: Address = "0x97f16A6458b0E09C49E00e051e2882948a13fc4A";
const RESERVE: Address = "0x3333333333333333333333333333333333333333";
const WALLET: Address = "0x2222222222222222222222222222222222222222";
const SANDISK: Address = "0xb200000000000000000000397293Cb8cda9a10c5";
const USDC = TOKENS.USDC.address;

const COMPUTE_REFUSED_FOR_SANDISK_2026_11_21: Hex =
  "0x6190b2b00000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000014490bfb8650000000000000000000000002fd0ba044faa96a9d1b0f010c0dac3f696aa2888575e24b400000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000044f7002a19000000000000000000000000b200000000000000000000397293cb8cda9a10c50000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000004a9e35b2f0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";

const BNKRMAX_REFUSED_TOO_SMALL_2026_11_21: Hex =
  "0x6190b2b00000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000010490bfb8650000000000000000000000002fd0ba044faa96a9d1b0f010c0dac3f696aa2888575e24b400000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008000000000000000000000000000000000000000000000000000000000000000c00000000000000000000000000000000000000000000000000000000000000004f6cdef70000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000004a9e35b2f0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";

const stablePool = (currency0: Address, currency1: Address, hooks: Address = BANKR_INDEX.hook) => ({
  currency0,
  currency1,
  fee: 0,
  tickSpacing: 1,
  hooks,
});

const MAG7_POOL: IndexBuyPool = { index: MAG7, key: stablePool(MAG7, USDC), zeroForOne: false };

interface Read {
  readonly address: Address;
  readonly functionName: string;
  readonly args?: readonly unknown[];
}

function chain(answer: (read: Read) => unknown) {
  const reads: Read[] = [];
  const readContract = async (read: Read) => {
    reads.push(read);
    return answer(read);
  };
  return { client: { readContract } as unknown as IndexRouterClient, reads };
}

function revertedWith(raw: Hex): never {
  throw Object.assign(new Error("execution reverted"), {
    cause: Object.assign(new Error("reverted"), { raw, cause: Object.assign(new Error("rpc"), { data: raw }) }),
  });
}

test("the buy pool is the stable pool, read from Bankr's hook, in either currency order", async () => {
  const usdcSecond = chain(() => [stablePool(MAG7, USDC), stablePool(MAG7, TOKENS.WETH.address)]);
  assert.deepEqual(await readIndexBuyPool(usdcSecond.client, MAG7), MAG7_POOL);
  assert.deepEqual(
    usdcSecond.reads.map(({ address, functionName, args }) => ({ address, functionName, args })),
    [{ address: BANKR_INDEX.hook, functionName: "poolsOf", args: [MAG7] }]
  );

  const usdcFirst = chain(() => [stablePool(USDC, BNKRMAX), stablePool(TOKENS.WETH.address, BNKRMAX)]);
  const pool = (await readIndexBuyPool(usdcFirst.client, BNKRMAX)) as IndexBuyPool;
  assert.equal(pool.zeroForOne, true);
});

test("a pool that does not trade USDC for this index through Bankr's hook is refused", async () => {
  const stranger: Address = "0x4444444444444444444444444444444444444444";
  for (const key of [
    stablePool(TOKENS.WETH.address, MAG7),
    stablePool(USDC, stranger),
    stablePool(MAG7, USDC, stranger),
  ]) {
    const result = (await readIndexBuyPool(chain(() => [key, key]).client, MAG7)) as Skip;
    assert.equal(result.reason, "unpriceable");
  }
});

test("an address Bankr's hook does not know has no buy pool", async () => {
  const result = (await readIndexBuyPool(chain(() => { throw new Error("UnknownIndex"); }).client, MAG7)) as Skip;
  assert.equal(result.reason, "unpriceable");
});

test("a quote asks the V4 quoter for an exact-input buy with no hook data", async () => {
  const { client, reads } = chain(() => [920_940_991_708_100_066n, 3_758_628n]);
  assert.deepEqual(await quoteIndexBuy(client, MAG7_POOL, 1_758_001n), {
    amountOut: 920_940_991_708_100_066n,
    gasLimit: 7_517_256n,
  });
  assert.equal(reads[0]!.address, UNISWAP_V4.quoter);
  assert.deepEqual(reads[0]!.args, [
    { poolKey: MAG7_POOL.key, zeroForOne: false, exactAmount: 1_758_001n, hookData: "0x" },
  ]);
});

test("a refused quote names Bankr's reason, read from the real nested revert", async () => {
  const sandisk = (await quoteIndexBuy(chain(() => revertedWith(COMPUTE_REFUSED_FOR_SANDISK_2026_11_21)).client, MAG7_POOL, 5_000_000n)) as Skip;
  assert.equal(sandisk.reason, "unpriceable");
  assert.equal(sandisk.detail, `ComponentStatus(${SANDISK}, MULTIPLIER_UNACKED)`);

  const tooSmall = (await quoteIndexBuy(chain(() => revertedWith(BNKRMAX_REFUSED_TOO_SMALL_2026_11_21)).client, MAG7_POOL, 1_000n)) as Skip;
  assert.equal(tooSmall.detail, "BuyTooSmall()");
});

test("the gas limit is twice the quoter's estimate, above every buy measured on a fork of Base", () => {
  const measured = [
    { stocks: 4, quoterEstimate: 1_505_335n, used: 1_567_356n },
    { stocks: 7, quoterEstimate: 3_758_628n, used: 3_882_169n },
    { stocks: 12, quoterEstimate: 3_914_110n, used: 3_998_404n },
  ];
  for (const { stocks, quoterEstimate, used } of measured) {
    assert.ok(quoterEstimate * INDEX_BUY_GAS_HEADROOM > (used * 3n) / 2n, `${stocks} stocks`);
  }
});

test("a refusal Bankr's list does not name is still reported, by its selector", () => {
  assert.equal(describeBuyRefusal("0xdeadbeef00"), "the buy quote was refused (0xdeadbeef)");
  assert.equal(describeBuyRefusal(undefined), "the buy quote failed without a reason");
});

test("a failed quote with no revert data says so", async () => {
  const result = (await quoteIndexBuy(chain(() => { throw new Error("fetch failed"); }).client, MAG7_POOL, 1n)) as Skip;
  assert.equal(result.detail, "the buy quote failed without a reason");
});

test("the minimum out keeps 99% of the quote, rounded down", () => {
  assert.equal(INDEX_BUY_SLIPPAGE_BPS, 100n);
  assert.equal(minimumIndexOut(920_940_991_708_100_066n), 911_731_581_791_019_065n);
  assert.equal(minimumIndexOut(99n), 98n);
  assert.equal(minimumIndexOut(1_000n, 0n), 1_000n);
});

test("the buy is one Universal Router call: settle USDC from the wallet, swap exact in, take the index into the reserve", () => {
  const call = encodeIndexBuy({
    pool: MAG7_POOL,
    amountIn: 5_000_000n,
    minAmountOut: 2_593_089_650_083_820_287n,
    recipient: RESERVE,
    deadline: 1_795_200_000n,
  });

  assert.equal(call.to, UNISWAP_V4.universalRouter);
  assert.equal(call.value, 0n);

  const { functionName, args } = decodeFunctionData({
    abi: parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]),
    data: call.data,
  });
  assert.equal(functionName, "execute");
  const [commands, inputs, deadline] = args;
  assert.equal(commands, "0x10");
  assert.equal(inputs.length, 1);
  assert.equal(deadline, 1_795_200_000n);

  const [actions, params] = decodeAbiParameters(parseAbiParameters("bytes, bytes[]"), inputs[0]!);
  assert.equal(actions, "0x0b060e");
  assert.equal(params.length, 3);

  assert.deepEqual(decodeAbiParameters(parseAbiParameters("address, uint256, bool"), params[0]!), [USDC, 5_000_000n, true]);

  const [swap] = decodeAbiParameters(
    parseAbiParameters([
      "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
      "struct ExactInputSingleParams { PoolKey poolKey; bool zeroForOne; uint128 amountIn; uint128 amountOutMinimum; bytes hookData; }",
      "ExactInputSingleParams",
    ]),
    params[1]!
  );
  assert.deepEqual(swap, {
    poolKey: MAG7_POOL.key,
    zeroForOne: false,
    amountIn: 5_000_000n,
    amountOutMinimum: 2_593_089_650_083_820_287n,
    hookData: "0x",
  });
  assert.equal(BigInt(params[1]!.slice(0, 66)), 32n);

  assert.deepEqual(decodeAbiParameters(parseAbiParameters("address, address, uint256"), params[2]!), [MAG7, RESERVE, 0n]);
});

test("the buy allowance reads USDC's approval of Permit2 and Permit2's approval of the router", async () => {
  const { client, reads } = chain(({ address }) =>
    address === USDC ? 50_000_000n : [40_000_000n, 1_800_000_000, 0]
  );
  assert.deepEqual(await readBuyAllowance(client, WALLET), {
    usdcToPermit2: 50_000_000n,
    permit2ToRouter: 40_000_000n,
    permit2ExpiresAt: 1_800_000_000,
  });
  assert.deepEqual(
    reads.map(({ address, args }) => ({ address, args })),
    [
      { address: USDC, args: [WALLET, UNISWAP_V4.permit2] },
      { address: UNISWAP_V4.permit2, args: [WALLET, USDC, UNISWAP_V4.universalRouter] },
    ]
  );
});

test("a buy is covered only when both allowances reach it and Permit2's has not expired", () => {
  const allowance = { usdcToPermit2: 5_000_000n, permit2ToRouter: 5_000_000n, permit2ExpiresAt: 1_000 };
  assert.equal(allowanceCovers(allowance, 5_000_000n, 999), true);
  assert.equal(allowanceCovers(allowance, 5_000_001n, 999), false);
  assert.equal(allowanceCovers({ ...allowance, usdcToPermit2: 0n }, 1n, 999), false);
  assert.equal(allowanceCovers({ ...allowance, permit2ToRouter: 0n }, 1n, 999), false);
  assert.equal(allowanceCovers(allowance, 1n, 1_000), false);
});

test("unreadable allowances are a skip, not a zero", async () => {
  const result = (await readBuyAllowance(chain(() => { throw new Error("rpc down"); }).client, WALLET)) as Skip;
  assert.equal(result.reason, "unpriceable");
});

test("the buy the skill rebuilds by hand is the call the API sends, in both currency orders", () => {
  const usdcFirstIndex: Address = "0xfffffffffffffffffffffffffffffffffffffff0";
  const pools: IndexBuyPool[] = [
    MAG7_POOL,
    { index: usdcFirstIndex, key: stablePool(USDC, usdcFirstIndex), zeroForOne: true },
  ];
  for (const pool of pools) {
    for (const amountIn of [1n, 2_760_000n, 1_000_000_000n]) {
      const order = { amountIn, minAmountOut: amountIn * 10n ** 11n, recipient: RESERVE, deadline: 1_795_000_900n };
      const byHand = encodeIndexBuyCall({
        usdc: USDC,
        pool: { index: pool.index, fee: pool.key.fee, tickSpacing: pool.key.tickSpacing, hooks: pool.key.hooks },
        ...order,
      });
      assert.equal(byHand, encodeIndexBuy({ pool, ...order }).data.toLowerCase(), `${pool.index} ${amountIn}`);
    }
  }
});

test("the Permit2 approval the skill builds by hand is the call viem builds", () => {
  const permit2Approve = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
  for (const [amount, expiration] of [[10_000_000n, 1_826_536_000], [(1n << 160n) - 1n, 2 ** 48 - 1]] as const) {
    const viaViem = encodeFunctionData({
      abi: permit2Approve,
      functionName: "approve",
      args: [USDC, UNISWAP_V4.universalRouter, amount, expiration],
    });
    assert.equal(encodePermit2Approve(USDC, UNISWAP_V4.universalRouter, amount, BigInt(expiration)), viaViem.toLowerCase());
  }
});
