import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  checkIndexBuy,
  checkStaqIndex,
  encodeIndexBuyCall,
  encodePermit2Approve,
  INDEX_BUY_CALL_WORDS,
  MAX_INDEX_BUY_DEADLINE_AHEAD_SECONDS,
  MAX_INDEX_BUY_GAS,
  MAX_INDEX_BUY_SLIPPAGE_BPS,
  planStocksSetup,
  STOCKS_APPROVAL_SECONDS,
  type BuyRoute,
  type IndexNav,
  type IndexPool,
  type IndexReading,
  type StocksAllowances,
} from "./buyGate.ts";
import {
  checkSave,
  encodeApprove,
  isRefusal,
  type AcceptedSave,
  type AuthorizedRule,
  type DerivedReserve,
  type UntrustedIndexBuy,
  type UntrustedQuote,
} from "./gate.ts";
import type { UsdMicros } from "./money.ts";
import type { Rule } from "./rules.ts";
import { splitSave } from "./saveSplit.ts";

const WALLET = "0xee478415cc7a4576E6E03150223044127Eb4D6B2";
const HUB = "0xBAd52264820F196258728ddBd2B6eE9076042b5A";
const RESERVE = "0xE03b26B45C42730D11a947784271085F351b6326";
const ATTACKER = "0x00000000000000000000000000000000DeadBeef";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ROUTER = "0x6fF5693b99212Da76ad316178A184AB56D299b43";
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const MAG7 = "0x4A2F6e708868d503fd6401c24Dd13Bb44136591f";
const BANKR_HOOK = "0x2Fd0ba044Faa96A9d1B0f010C0Dac3F696aA2888";
const STAQ_LAUNCHER = "0x0000000000000000000000000000000000000F33";
const MAG7_LAUNCHER = "0xF76210dB42f16D422cea31945F1E82b8fF350ABb";
const MAG7_SALT = "0x01a4ad621911ca1c49dadae9d77ec1fe5fd0eada3671ebad0aa27b75fdaf4e34";
const STAQS_ADDRESS_FOR_MAG7_SALT = "0x20528d3d01160DE4F90848022A99D0E280bf8785";
const REF = "0x1111111111111111111111111111111111111111111111111111111111111111";
const NOW = 1_795_000_000n;
const DEADLINE = NOW + 900n;
const QUOTED_OUT = 2_606_428_251_444_041_330n;
const MIN_OUT = 2_580_363_968_929_600_916n;
const UINT160_MAX = (1n << 160n) - 1n;
const UINT48_MAX = (1n << 48n) - 1n;

const VIEM_MAG7_BUY_INTO_RESERVE = [
  "0x3593564c00000000000000000000000000000000000000000000000000000000000000600000000000000000000000",
  "0000000000000000000000000000000000000000a0000000000000000000000000000000000000000000000000000000",
  "006afd8a4400000000000000000000000000000000000000000000000000000000000000011000000000000000000000",
  "000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
  "000000000100000000000000000000000000000000000000000000000000000000000000200000000000000000000000",
  "000000000000000000000000000000000000000380000000000000000000000000000000000000000000000000000000",
  "000000004000000000000000000000000000000000000000000000000000000000000000800000000000000000000000",
  "0000000000000000000000000000000000000000030b060e000000000000000000000000000000000000000000000000",
  "000000000000000000000000000000000000000000000000000000000000000000000000030000000000000000000000",
  "000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000",
  "00000000e000000000000000000000000000000000000000000000000000000000000002600000000000000000000000",
  "000000000000000000000000000000000000000060000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b",
  "54bda0291300000000000000000000000000000000000000000000000000000000004c4b400000000000000000000000",
  "000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000",
  "000000016000000000000000000000000000000000000000000000000000000000000000200000000000000000000000",
  "004a2f6e708868d503fd6401c24dd13bb44136591f000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b",
  "54bda0291300000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
  "0000000000000000000000000000000000000000010000000000000000000000002fd0ba044faa96a9d1b0f010c0dac3",
  "f696aa288800000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
  "0000000000000000000000000000000000004c4b4000000000000000000000000000000000000000000000000023cf4b",
  "5bbf44159400000000000000000000000000000000000000000000000000000000000001200000000000000000000000",
  "000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
  "00000000600000000000000000000000004a2f6e708868d503fd6401c24dd13bb44136591f0000000000000000000000",
  "00e03b26b45c42730d11a947784271085f351b6326000000000000000000000000000000000000000000000000000000",
  "0000000000",
].join("");

const VIEM_PERMIT2_APPROVE_ROUTER = [
  "0x87517c45000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda029130000000000000000000000",
  "006ff5693b99212da76ad316178a184ab56d299b43000000000000000000000000000000000000000000000000000000",
  "0000989680000000000000000000000000000000000000000000000000000000006cdebdc4",
].join("");

const MAG7_POOL: IndexPool = { index: MAG7, fee: 0, tickSpacing: 1, hooks: BANKR_HOOK };
const ROUTE: BuyRoute = { usdc: USDC, router: ROUTER, hook: BANKR_HOOK, launcher: STAQ_LAUNCHER };
const STAQS_MAG7: IndexReading = {
  index: MAG7,
  isBankrIndex: true,
  launcher: STAQ_LAUNCHER,
  launchedAt: MAG7,
  stablePool: { currency0: MAG7, currency1: USDC, fee: 0, tickSpacing: 1, hooks: BANKR_HOOK },
};

const derived: DerivedReserve = { wallet: WALLET, chainId: 8453, hub: HUB, reserve: RESERVE, onChainOwner: WALLET };

const halfInStocks: Rule = {
  mode: "percent",
  enabled: true,
  rateBps: 1_000n,
  types: ["buy", "sell", "send"],
  split: { morphoBps: 5_000n, stocksBps: 5_000n },
};

const allMorpho: Rule = { mode: "percent", enabled: true, rateBps: 1_000n, types: ["buy", "sell", "send"] };

function authorized(rule: Rule): AuthorizedRule {
  return { rule, version: 2, wallet: WALLET, chainId: 8453 };
}

function buy(overrides: Partial<UntrustedIndexBuy> = {}): UntrustedIndexBuy {
  return {
    index: MAG7,
    indexSalt: MAG7_SALT,
    amountIn: "5000000",
    quotedOut: String(QUOTED_OUT),
    minAmountOut: String(MIN_OUT),
    to: ROUTER,
    data: VIEM_MAG7_BUY_INTO_RESERVE,
    value: "0",
    gasLimit: "3010670",
    deadline: String(DEADLINE),
    ...overrides,
  };
}

function quote(offered: UntrustedIndexBuy | null = buy(), overrides: Partial<UntrustedQuote> = {}): UntrustedQuote {
  return {
    decision: "allocate",
    ref: REF,
    token: USDC,
    amount: "15000000",
    to: RESERVE,
    txType: "buy",
    allocUsdMicros: "20000000",
    ruleVersion: "2",
    ...(offered === null ? {} : { stocks: { buy: offered } }),
    ...overrides,
  };
}

function save(offered: UntrustedQuote) {
  return checkSave({
    quote: offered,
    derived,
    authorized: authorized(halfInStocks),
    pinnedFundingToken: USDC,
    pinnedFundingDecimals: 6,
    evidence: { kind: "stable_leg", usdMicros: 200_000_000n as UsdMicros },
    executedType: "buy",
    execution: undefined,
    chainId: 8453,
  });
}

function accepted(offered: UntrustedQuote): AcceptedSave {
  const result = save(offered);
  assert.ok(!isRefusal(result), isRefusal(result) ? result.detail : "");
  return result;
}

const MAG7_NAV: IndexNav = { navPerShareE18: 1_903_056_762_369_517_593n, complete: true };

function check(
  offered: UntrustedIndexBuy = buy(),
  options: {
    quoted?: UntrustedQuote;
    reading?: IndexReading | null;
    rule?: Rule;
    now?: bigint;
    nav?: IndexNav | null;
    waiting?: bigint;
  } = {}
) {
  return checkIndexBuy({
    buy: offered,
    accepted: accepted(options.quoted ?? quote(offered)),
    derived,
    authorized: authorized(options.rule ?? halfInStocks),
    waitingInOwnRecords: options.waiting ?? 0n,
    route: ROUTE,
    indexReading: options.reading === null ? undefined : (options.reading ?? STAQS_MAG7),
    nowSeconds: options.now ?? NOW,
    nav: options.nav === null ? undefined : (options.nav ?? MAG7_NAV),
  });
}

function reasonOf(result: unknown): string | undefined {
  return isRefusal(result) ? result.reason : undefined;
}

function withWord(data: string, at: number, replacement: string): string {
  const start = 10 + at * 64;
  return `${data.slice(0, start)}${replacement}${data.slice(start + 64)}`;
}

function wordAt(data: string, at: number): string {
  return data.slice(10 + at * 64, 10 + (at + 1) * 64);
}

function addressWordOf(address: string): string {
  return address.slice(2).toLowerCase().padStart(64, "0");
}

function buyOf(amountIn: bigint): UntrustedIndexBuy {
  const quotedOut = (QUOTED_OUT * amountIn) / 5_000_000n;
  const minAmountOut = (quotedOut * (10_000n - MAX_INDEX_BUY_SLIPPAGE_BPS)) / 10_000n;
  return buy({
    amountIn: String(amountIn),
    quotedOut: String(quotedOut),
    minAmountOut: String(minAmountOut),
    data: encodeIndexBuyCall({ usdc: USDC, pool: MAG7_POOL, amountIn, minAmountOut, recipient: RESERVE, deadline: DEADLINE }),
  });
}

test("the buy the skill rebuilds is byte for byte the call viem builds for the API", () => {
  const rebuilt = encodeIndexBuyCall({
    usdc: USDC,
    pool: MAG7_POOL,
    amountIn: 5_000_000n,
    minAmountOut: MIN_OUT,
    recipient: RESERVE,
    deadline: DEADLINE,
  });
  assert.equal(rebuilt, VIEM_MAG7_BUY_INTO_RESERVE);
  assert.equal((rebuilt.length - 10) / 64, INDEX_BUY_CALL_WORDS);
});

test("the Permit2 approval the skill builds is the call viem builds", () => {
  assert.equal(encodePermit2Approve(USDC, ROUTER, 10_000_000n, 1_826_536_900n), VIEM_PERMIT2_APPROVE_ROUTER);
  assert.throws(() => encodePermit2Approve(USDC, ROUTER, 1n << 160n, 1n), RangeError);
  assert.throws(() => encodePermit2Approve(USDC, ROUTER, 1n, 1n << 48n), RangeError);
});

test("a save split between a buy and the hub is accepted, and a buy that does not happen allocates the whole save", () => {
  const result = check();
  assert.ok(!isRefusal(result) && result.kind === "buy");
  assert.equal(result.to, ROUTER.toLowerCase());
  assert.equal(result.data, VIEM_MAG7_BUY_INTO_RESERVE);
  assert.equal(result.value, 0n);
  assert.equal(result.gasLimit, 3_010_670n);
  assert.equal(result.amountIn, 5_000_000n);
  assert.equal(result.allocateAfterBuy, 15_000_000n);
  assert.equal(result.allocateIfNotBought, 20_000_000n);
});

test("counterexample: a buy that delivers the index into the wallet, or anyone else, is refused", () => {
  for (const recipient of [WALLET, ATTACKER]) {
    const data = withWord(VIEM_MAG7_BUY_INTO_RESERVE, 34, addressWordOf(recipient));
    assert.equal(reasonOf(check(buy({ data }))), "calldata_unexpected", recipient);
  }
});

test("counterexample: every word of the call is compared, not only where it goes", () => {
  for (let at = 0; at < INDEX_BUY_CALL_WORDS; at += 1) {
    const changed = (BigInt(`0x${wordAt(VIEM_MAG7_BUY_INTO_RESERVE, at)}`) ^ 1n).toString(16).padStart(64, "0");
    const data = withWord(VIEM_MAG7_BUY_INTO_RESERVE, at, changed);
    assert.equal(reasonOf(check(buy({ data }))), "calldata_unexpected", `word ${at}`);
  }
  assert.equal(reasonOf(check(buy({ data: `${VIEM_MAG7_BUY_INTO_RESERVE}${"0".repeat(64)}` }))), "calldata_unexpected");
});

test("a buy covering the whole save leaves nothing for the hub, and falls back to all of it", () => {
  const offered = buyOf(20_000_000n);
  const result = check(offered, { quoted: quote(offered, { amount: "0" }), waiting: 10_000_000n });
  assert.ok(!isRefusal(result) && result.kind === "buy");
  assert.equal(result.allocateAfterBuy, 0n);
  assert.equal(result.allocateIfNotBought, 20_000_000n);
});

test("the save's own check counts the buy: amount plus the buy must be the whole save", () => {
  assert.ok(!isRefusal(save(quote())));
  assert.equal(reasonOf(save(quote(buy(), { amount: "20000000" }))), "amount_inconsistent");
  assert.equal(reasonOf(save(quote(buy({ amountIn: "4000000" })))), "amount_inconsistent");
  assert.equal(reasonOf(save(quote(null, { amount: "0" }))), "amount_malformed");
  assert.equal(reasonOf(save(quote(buy({ amountIn: "5e6" })))), "amount_malformed");
  assert.equal(reasonOf(save(quote(buy({ amountIn: "0" }), { amount: "20000000" }))), "amount_malformed");
  assert.ok(!isRefusal(save(quote(null, { amount: "20000000" }))));
});

test("a buy the signed rule never asked for is refused, even when the index cannot be read", () => {
  assert.equal(reasonOf(check(buy(), { rule: allMorpho })), "buy_not_in_rule");
  assert.equal(reasonOf(check(buy(), { rule: allMorpho, reading: null })), "buy_not_in_rule");
});

function buyFromSaveOf20(amountIn: bigint, waiting: bigint, rule?: Rule) {
  const offered = buyOf(amountIn);
  const quoted = quote(offered, { amount: String(20_000_000n - amountIn) });
  return check(offered, { quoted, waiting, ...(rule === undefined ? {} : { rule }) });
}

test("a buy may spend the signed share of the save and not a cent more", () => {
  const atTheLimit = buyFromSaveOf20(10_000_000n, 0n);
  assert.ok(!isRefusal(atTheLimit) && atTheLimit.kind === "buy");
  assert.equal(reasonOf(buyFromSaveOf20(10_000_001n, 0n)), "buy_exceeds_share");
  assert.equal(reasonOf(buyFromSaveOf20(20_000_000n, 0n)), "buy_exceeds_share");
});

test("what waits in the agent's own records raises the limit by exactly that much", () => {
  const withWaiting = buyFromSaveOf20(13_000_000n, 3_000_000n);
  assert.ok(!isRefusal(withWaiting) && withWaiting.kind === "buy");
  assert.equal(reasonOf(buyFromSaveOf20(13_000_001n, 3_000_000n)), "buy_exceeds_share");
});

test("counterexample: a waiting amount only the API claims does not raise the limit", () => {
  const offered = buyOf(20_000_000n);
  const claimed = { shareOfSave: "10000000", waitingBefore: "10000000", waitingAfter: "0", buy: offered };
  const quoted = quote(offered, { amount: "0", stocks: claimed });
  assert.equal(reasonOf(check(offered, { quoted, waiting: 0n })), "buy_exceeds_share");
});

test("a buy above the share is refused even when the index or its NAV cannot be read", () => {
  const offered = buyOf(20_000_000n);
  const quoted = quote(offered, { amount: "0" });
  assert.equal(reasonOf(check(offered, { quoted, reading: null })), "buy_exceeds_share");
  assert.equal(reasonOf(check(offered, { quoted, nav: null })), "buy_exceeds_share");
});

test("every buy the API plans is within the limit, including one rounded up over a leftover under a cent", () => {
  for (const stocksBps of [1_000n, 5_000n, 9_999n, 10_000n]) {
    const split = { morphoBps: 10_000n - stocksBps, stocksBps };
    const rule: Rule = { ...halfInStocks, split };
    for (const waiting of [0n, 1n, 3_000_000n, 9_990_000n, 9_990_001n, 9_999_999n, 50_000_000n]) {
      const plan = splitSave({ save: 20_000_000n, split, waitingForStocks: waiting, buyMinimum: 1n });
      const label = `${stocksBps} bps, ${waiting} waiting`;
      const planned = buyFromSaveOf20(plan.buy, waiting, rule);
      assert.ok(!isRefusal(planned) && planned.kind === "buy", label);
      if (plan.buy < 20_000_000n) {
        assert.equal(reasonOf(buyFromSaveOf20(plan.buy + 1n, waiting, rule)), "buy_exceeds_share", label);
      }
    }
  }
});

test("a signed share smaller than the one the save was quoted with lowers the limit", () => {
  const tenth: Rule = { ...halfInStocks, split: { morphoBps: 9_000n, stocksBps: 1_000n } };
  assert.equal(reasonOf(check(buy(), { rule: tenth })), "buy_exceeds_share");
});

test("a negative waiting amount is a bug in the caller, not a quote to judge", () => {
  assert.throws(() => check(buy(), { waiting: -1n }), RangeError);
});

test("when the index cannot be read on chain, nothing is bought and the whole save goes to the hub", () => {
  const result = check(buy(), { reading: null });
  assert.deepEqual(result, { kind: "no_buy", reason: "index_unreadable", allocate: 20_000_000n });
});

test("an index STAQ's wallet did not launch is refused, however well formed the call", () => {
  const launchedBySomeoneElse = { ...STAQS_MAG7, launchedAt: STAQS_ADDRESS_FOR_MAG7_SALT };
  assert.equal(reasonOf(check(buy(), { reading: launchedBySomeoneElse })), "not_staq_index");
  const provedForItsOwnLauncher = { ...STAQS_MAG7, launcher: MAG7_LAUNCHER };
  assert.equal(reasonOf(check(buy(), { reading: provedForItsOwnLauncher })), "not_staq_index");
});

test("an address Bankr's factory does not know is refused, even where STAQ's wallet would launch one", () => {
  const other = { ...MAG7_POOL, index: ATTACKER };
  const data = encodeIndexBuyCall({ usdc: USDC, pool: other, amountIn: 5_000_000n, minAmountOut: MIN_OUT, recipient: RESERVE, deadline: DEADLINE });
  const reading: IndexReading = {
    index: ATTACKER,
    isBankrIndex: false,
    launcher: STAQ_LAUNCHER,
    launchedAt: ATTACKER,
    stablePool: { currency0: ATTACKER, currency1: USDC, fee: 0, tickSpacing: 1, hooks: BANKR_HOOK },
  };
  assert.equal(reasonOf(check(buy({ index: ATTACKER, data }), { reading })), "not_staq_index");
});

test("a reading about any address but the index the quote names is refused", () => {
  const other = { ...MAG7_POOL, index: ATTACKER };
  const data = encodeIndexBuyCall({ usdc: USDC, pool: other, amountIn: 5_000_000n, minAmountOut: MIN_OUT, recipient: RESERVE, deadline: DEADLINE });
  assert.equal(reasonOf(check(buy({ index: ATTACKER, data }))), "index_mismatch");
});

test("a pool that skips Bankr's hook, or does not trade USDC for the index, is refused", () => {
  const pool = STAQS_MAG7.stablePool;
  for (const stablePool of [
    { ...pool, hooks: ATTACKER },
    { ...pool, currency1: ATTACKER },
    { ...pool, currency0: USDC, currency1: USDC },
  ]) {
    assert.equal(reasonOf(check(buy(), { reading: { ...STAQS_MAG7, stablePool } })), "not_staq_index");
  }
});

test("STAQ's index gives its pool from the chain, in either currency order and any letter case", () => {
  assert.deepEqual(checkStaqIndex(STAQS_MAG7, ROUTE), {
    index: MAG7.toLowerCase(),
    fee: 0,
    tickSpacing: 1,
    hooks: BANKR_HOOK.toLowerCase(),
  });
  const flipped: IndexReading = {
    ...STAQS_MAG7,
    launcher: STAQ_LAUNCHER.toUpperCase().replace("0X", "0x"),
    launchedAt: MAG7.toLowerCase(),
    stablePool: { ...STAQS_MAG7.stablePool, currency0: USDC, currency1: MAG7 },
  };
  assert.ok(!isRefusal(checkStaqIndex(flipped, ROUTE)));
});

test("a buy addressed anywhere but the pinned router, or carrying native value, is refused", () => {
  assert.equal(reasonOf(check(buy({ to: ATTACKER }))), "calldata_unexpected");
  assert.equal(reasonOf(check(buy({ value: "1" }))), "value_not_zero");
});

test("a buy amount other than the one the save was checked with is refused", () => {
  assert.equal(reasonOf(check(buyOf(6_000_000n), { quoted: quote() })), "amount_inconsistent");
});

test("a minimum out of zero, above the quote, or more than 1% below it is refused", () => {
  for (const minAmountOut of ["0", String(QUOTED_OUT + 1n), String(MIN_OUT - 1n), "1.5"]) {
    assert.equal(reasonOf(check(buy({ minAmountOut }))), "buy_terms_invalid", minAmountOut);
  }
  assert.equal(reasonOf(check(buy({ quotedOut: "0" }))), "buy_terms_invalid");
});

test("a deadline already past, or further ahead than a fresh quote gives, is refused", () => {
  assert.equal(reasonOf(check(buy(), { now: DEADLINE })), "buy_terms_invalid");
  assert.equal(reasonOf(check(buy(), { now: DEADLINE - MAX_INDEX_BUY_DEADLINE_AHEAD_SECONDS - 1n })), "buy_terms_invalid");
  assert.ok(!isRefusal(check(buy(), { now: DEADLINE - MAX_INDEX_BUY_DEADLINE_AHEAD_SECONDS })));
});

test("a gas limit of zero or above the pinned ceiling is refused", () => {
  assert.equal(reasonOf(check(buy({ gasLimit: "0" }))), "buy_terms_invalid");
  assert.equal(reasonOf(check(buy({ gasLimit: String(MAX_INDEX_BUY_GAS + 1n) }))), "buy_terms_invalid");
  assert.ok(!isRefusal(check(buy({ gasLimit: String(MAX_INDEX_BUY_GAS) }))));
});

function setup(allowances: Partial<StocksAllowances>, budget = 10_000_000n) {
  return planStocksSetup({
    allowances: { usdcToPermit2: 0n, permit2ToRouter: 0n, permit2ExpiresAt: 0n, ...allowances },
    budget,
    nowSeconds: NOW,
    usdc: USDC,
    permit2: PERMIT2,
    router: ROUTER,
  });
}

test("a fresh wallet gets both approvals, each for exactly the budget", () => {
  assert.deepEqual(setup({}), [
    { to: USDC.toLowerCase(), data: encodeApprove(PERMIT2, 10_000_000n), value: 0n },
    {
      to: PERMIT2.toLowerCase(),
      data: encodePermit2Approve(USDC, ROUTER, 10_000_000n, NOW + STOCKS_APPROVAL_SECONDS),
      value: 0n,
    },
  ]);
});

test("approvals the wallet already has are left alone", () => {
  assert.deepEqual(setup({ usdcToPermit2: UINT160_MAX, permit2ToRouter: UINT160_MAX, permit2ExpiresAt: NOW + 1n }), []);
});

test("an approval is raised to the budget, never lowered and never shortened", () => {
  assert.deepEqual(
    setup({ usdcToPermit2: 3_000_000n, permit2ToRouter: 50_000_000n, permit2ExpiresAt: NOW + 10n }).map((step) => step.data),
    [encodeApprove(PERMIT2, 10_000_000n)]
  );
  assert.deepEqual(
    setup({ usdcToPermit2: 20_000_000n, permit2ToRouter: 1_000_000n, permit2ExpiresAt: UINT48_MAX }).map((step) => step.data),
    [encodePermit2Approve(USDC, ROUTER, 10_000_000n, UINT48_MAX)]
  );
});

test("a stocks budget of zero is not a budget", () => {
  assert.throws(() => setup({}, 0n), RangeError);
});

test("an expired approval is worth nothing, so it is renewed at the budget, never at its old amount", () => {
  for (const old of [50_000_000n, UINT160_MAX]) {
    assert.deepEqual(
      setup({ usdcToPermit2: UINT160_MAX, permit2ToRouter: old, permit2ExpiresAt: NOW }).map((step) => step.data),
      [encodePermit2Approve(USDC, ROUTER, 10_000_000n, NOW + STOCKS_APPROVAL_SECONDS)]
    );
  }
});

test("a buy whose minimum is worth less than 95% of the spend at the index's own NAV is not made, and the whole save goes to the hub", () => {
  const notBought = { kind: "no_buy", reason: "below_nav_floor", allocate: 20_000_000n };
  assert.deepEqual(check(buy(), { nav: { navPerShareE18: 1_700_000_000_000_000_000n, complete: true } }), notBought);

  const floorNav = (5_000_000n * 9_500n * 10n ** 30n + MIN_OUT * 10_000n - 1n) / (MIN_OUT * 10_000n);
  assert.equal(check(buy(), { nav: { navPerShareE18: floorNav, complete: true } }).kind, "buy");
  assert.deepEqual(check(buy(), { nav: { navPerShareE18: floorNav - 1n, complete: true } }), notBought);
});

test("with the index's NAV unreadable or incomplete there is no independent floor, so nothing is bought", () => {
  const notBought = { kind: "no_buy", reason: "nav_unavailable", allocate: 20_000_000n };
  assert.deepEqual(check(buy(), { nav: null }), notBought);
  assert.deepEqual(check(buy(), { nav: { ...MAG7_NAV, complete: false } }), notBought);
});

test("a buy the API got wrong is refused whatever the NAV says", () => {
  assert.equal(reasonOf(check(buy({ value: "1" }), { nav: null })), "value_not_zero");
  assert.equal(reasonOf(check(buy(), { rule: allMorpho, nav: null })), "buy_not_in_rule");
});
