import { strict as assert } from "node:assert";
import { test } from "node:test";
import { decodeAbiParameters, decodeFunctionData, getAddress, parseAbi, parseAbiParameters, type Address } from "viem";
import { skip, type Rule, type Skip } from "@staq/core";
import { BANKR_INDEX, TOKENS, UNISWAP_V4, type BuyAllowance, type IndexBuyPool } from "@staq/chains";
import {
  INDEX_BUY_DEADLINE_SECONDS,
  planSave,
  readStocksPlan,
  storeStocksPlan,
  type IndexChain,
  type SavePlanInput,
} from "./stocks.ts";

const WALLET = getAddress("0x2222222222222222222222222222222222222222");
const RESERVE = getAddress("0x3333333333333333333333333333333333333333");
const INDEX = getAddress("0x4A2F6e708868d503fd6401c24Dd13Bb44136591f");
const SALT = "0x01a4ad621911ca1c49dadae9d77ec1fe5fd0eada3671ebad0aa27b75fdaf4e34";
const NOW = 1_795_000_000n;
const ELEVEN_STOCKS_MINIMUM = 2_760_078n;
const usd = (dollars: number) => BigInt(Math.round(dollars * 1_000_000));

const POOL: IndexBuyPool = {
  index: INDEX,
  key: { currency0: INDEX, currency1: TOKENS.USDC.address, fee: 0, tickSpacing: 1, hooks: BANKR_INDEX.hook },
  zeroForOne: false,
};

const halfStocks: Rule = {
  mode: "percent",
  enabled: true,
  rateBps: 1_000n,
  types: ["buy", "sell", "send"],
  split: { morphoBps: 5_000n, stocksBps: 5_000n },
};

const approved: BuyAllowance = { usdcToPermit2: usd(1_000), permit2ToRouter: usd(1_000), permit2ExpiresAt: Number(NOW) + 86_400 };

function indexChain(overrides: Partial<IndexChain> = {}) {
  const asked: string[] = [];
  const chain: IndexChain = {
    async indexBuyMinimum(index) {
      asked.push(`minimum ${index}`);
      return ELEVEN_STOCKS_MINIMUM;
    },
    async buyAllowance(wallet) {
      asked.push(`allowance ${wallet}`);
      return approved;
    },
    async staqIndexPool(index) {
      asked.push(`pool ${index}`);
      return POOL;
    },
    async quoteIndexBuy(_pool, amountIn) {
      asked.push(`quote ${amountIn}`);
      return { amountOut: amountIn * 500_000_000_000n, gasLimit: 7_517_256n };
    },
    async indexNav(index) {
      asked.push(`nav ${index}`);
      return { navPerShareE18: 2_000_000_000_000_000_000n, complete: true };
    },
    ...overrides,
  };
  return { chain, asked };
}

const input = (overrides: Partial<SavePlanInput> = {}): SavePlanInput => ({
  rule: halfStocks,
  wallet: WALLET,
  reserve: RESERVE,
  save: usd(10),
  waitingForStocks: 0n,
  nowSeconds: NOW,
  ...overrides,
});

test("an all-Morpho rule allocates the whole save and asks the index nothing", async () => {
  const { chain, asked } = indexChain();
  const { split: _none, ...allMorpho } = halfStocks;
  assert.deepEqual(await planSave(input({ rule: allMorpho }), { index: INDEX, salt: SALT, chain }), { allocate: usd(10) });
  assert.deepEqual(asked, []);
});

test("a save big enough buys its stocks share into the reserve and allocates the rest", async () => {
  const { chain, asked } = indexChain();
  const plan = await planSave(input(), { index: INDEX, salt: SALT, chain });

  assert.equal(plan.allocate, usd(5));
  assert.equal(plan.stocks?.shareOfSave, usd(5));
  assert.equal(plan.stocks?.waitingAfter, 0n);
  assert.equal(plan.stocks?.notBuying, undefined);

  const buy = plan.stocks!.buy!;
  assert.equal(buy.index, INDEX);
  assert.equal(buy.indexSalt, SALT);
  assert.equal(buy.amountIn, usd(5));
  assert.equal(buy.quotedOut, usd(5) * 500_000_000_000n);
  assert.equal(buy.minAmountOut, (buy.quotedOut * 99n) / 100n);
  assert.equal(buy.gasLimit, 7_517_256n);
  assert.equal(buy.deadline, NOW + INDEX_BUY_DEADLINE_SECONDS);
  assert.equal(buy.to, UNISWAP_V4.universalRouter);
  assert.equal(buy.value, 0n);
  assert.deepEqual(asked, [`pool ${INDEX}`, `minimum ${INDEX}`, `allowance ${WALLET}`, `quote ${usd(5)}`, `nav ${INDEX}`]);

  const [, inputs] = decodeFunctionData({
    abi: parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]),
    data: buy.data,
  }).args;
  const [, params] = decodeAbiParameters(parseAbiParameters("bytes, bytes[]"), inputs[0]!);
  const [, recipient] = decodeAbiParameters(parseAbiParameters("address, address, uint256"), params[2]!);
  assert.equal(recipient, RESERVE);
});

test("a save catches up on what waits, with its own money only", async () => {
  const { chain } = indexChain();
  const plan = await planSave(input({ waitingForStocks: usd(3) }), { index: INDEX, salt: SALT, chain });
  assert.equal(plan.stocks?.buy?.amountIn, usd(8));
  assert.equal(plan.allocate, usd(2));
  assert.equal(plan.stocks?.waitingBefore, usd(3));
  assert.equal(plan.stocks?.waitingAfter, 0n);
});

test("without a STAQ index the whole save is USDC and its stocks share waits", async () => {
  const plan = await planSave(input({ waitingForStocks: usd(1) }));
  assert.deepEqual(plan, {
    allocate: usd(10),
    stocks: { shareOfSave: usd(5), waitingBefore: usd(1), waitingAfter: usd(6), notBuying: { reason: "no_index" } },
  });
});

test("without a reserve to deliver into, nothing is bought", async () => {
  const { chain, asked } = indexChain();
  const { reserve: _none, ...noReserve } = input();
  const plan = await planSave(noReserve, { index: INDEX, salt: SALT, chain });
  assert.equal(plan.stocks?.notBuying?.reason, "no_reserve");
  assert.equal(plan.allocate, usd(10));
  assert.deepEqual(asked, []);
});

test("an index that fails the on-chain STAQ check buys nothing and reads nothing else, and the save still goes through", async () => {
  const notStaqs = `${INDEX} is not STAQ's index: STAQ's wallet did not launch it: with this salt, STAQ's wallet's index would be 0x20528d3d01160de4f90848022a99d0e280bf8785`;
  const { chain, asked } = indexChain({ staqIndexPool: async () => skip("unpriceable", notStaqs) });
  const plan = await planSave(input(), { index: INDEX, salt: SALT, chain });
  assert.deepEqual(plan, {
    allocate: usd(10),
    stocks: {
      shareOfSave: usd(5),
      waitingBefore: 0n,
      waitingAfter: usd(5),
      notBuying: { reason: "index_unavailable", detail: notStaqs },
    },
  });
  assert.deepEqual(asked, []);
});

test("with no launch salt set, nothing is read or bought, and the save still goes through", async () => {
  const { chain, asked } = indexChain();
  const plan = await planSave(input(), { index: INDEX, chain });
  assert.deepEqual(plan.stocks?.notBuying, {
    reason: "index_unavailable",
    detail: "the STAQ index's launch salt is not set (STAQ_INDEX_SALT)",
  });
  assert.equal(plan.allocate, usd(10));
  assert.deepEqual(asked, []);
});

test("a buy below the minimum waits, and says how big a buy has to be", async () => {
  const { chain, asked } = indexChain();
  const plan = await planSave(input({ save: usd(2) }), { index: INDEX, salt: SALT, chain });
  assert.deepEqual(plan, {
    allocate: usd(2),
    stocks: {
      shareOfSave: usd(1),
      waitingBefore: 0n,
      waitingAfter: usd(1),
      notBuying: { reason: "below_minimum", minimumBuy: ELEVEN_STOCKS_MINIMUM },
    },
  });
  assert.deepEqual(asked, [`pool ${INDEX}`, `minimum ${INDEX}`]);
});

test("a wallet that has not approved Permit2 for the buy saves everything as USDC", async () => {
  for (const allowance of [
    { ...approved, usdcToPermit2: 0n },
    { ...approved, permit2ToRouter: usd(4.99) },
    { ...approved, permit2ExpiresAt: Number(NOW) },
  ]) {
    const { chain, asked } = indexChain({ buyAllowance: async () => allowance });
    const plan = await planSave(input(), { index: INDEX, salt: SALT, chain });
    assert.equal(plan.stocks?.notBuying?.reason, "not_approved");
    assert.equal(plan.allocate, usd(10));
    assert.equal(plan.stocks?.waitingAfter, usd(5));
    assert.ok(!asked.some((step) => step.startsWith("quote")), "quoted a buy the wallet cannot pay for");
  }
});

test("a buy Bankr refuses saves everything as USDC and passes on Bankr's reason", async () => {
  const sandisk = "ComponentStatus(0xb200000000000000000000397293Cb8cda9a10c5, MULTIPLIER_UNACKED)";
  const { chain } = indexChain({ quoteIndexBuy: async () => skip("unpriceable", sandisk) });
  const plan = await planSave(input({ waitingForStocks: usd(3) }), { index: INDEX, salt: SALT, chain });
  assert.deepEqual(plan, {
    allocate: usd(10),
    stocks: {
      shareOfSave: usd(5),
      waitingBefore: usd(3),
      waitingAfter: usd(8),
      notBuying: { reason: "buy_refused", detail: sandisk },
    },
  });
});

test("an index whose terms, allowances or pool cannot be read is unavailable, and nothing is bought", async () => {
  const unreadable = async (): Promise<Skip> => skip("unpriceable", "rpc down");
  for (const broken of [
    { indexBuyMinimum: unreadable },
    { buyAllowance: unreadable },
    { staqIndexPool: unreadable },
  ]) {
    const { chain } = indexChain(broken);
    const plan = await planSave(input(), { index: INDEX, salt: SALT, chain });
    assert.deepEqual(plan.stocks?.notBuying, { reason: "index_unavailable", detail: "rpc down" });
    assert.equal(plan.allocate, usd(10));
  }
});

test("a stored plan reads back exactly, with or without a buy", async () => {
  const { chain } = indexChain();
  const bought = (await planSave(input(), { index: INDEX, salt: SALT, chain })).stocks!;
  const waiting = (await planSave(input({ save: usd(2) }), { index: INDEX, salt: SALT, chain })).stocks!;
  const refused = (await planSave(input(), { index: INDEX, salt: SALT, chain: indexChain({ quoteIndexBuy: async () => skip("unpriceable", "BuysPaused()") }).chain })).stocks!;

  for (const plan of [bought, waiting, refused]) {
    const stored = JSON.parse(JSON.stringify(storeStocksPlan(plan)));
    assert.deepEqual(readStocksPlan(stored), plan);
  }
});

test("a buy quoted below the index's own NAV floor is not offered, and its share waits", async () => {
  const { chain } = indexChain({ indexNav: async () => ({ navPerShareE18: 1_500_000_000_000_000_000n, complete: true }) });
  const plan = await planSave(input(), { index: INDEX, salt: SALT, chain });
  assert.equal(plan.stocks?.buy, undefined);
  assert.deepEqual(plan.stocks?.notBuying, {
    reason: "buy_refused",
    detail: "the quoted minimum is worth less than 95% of the spend at the index's own NAV",
  });
  assert.equal(plan.allocate, usd(10));
});

test("an index whose NAV cannot be read, or is incomplete, is unavailable, and nothing is bought", async () => {
  for (const indexNav of [
    async (): Promise<Skip> => skip("unpriceable", "rpc down"),
    async () => ({ navPerShareE18: 2_000_000_000_000_000_000n, complete: false }),
  ]) {
    const plan = await planSave(input(), { index: INDEX, salt: SALT, chain: indexChain({ indexNav }).chain });
    assert.equal(plan.stocks?.buy, undefined);
    assert.equal(plan.stocks?.notBuying?.reason, "index_unavailable");
    assert.equal(plan.allocate, usd(10));
  }
});
