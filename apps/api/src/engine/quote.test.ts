import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Address, type Hash } from "viem";
import { skip, type AssetSpec, type Skip, type UsdMicros } from "@staq/core";
import { computeRef, TOKENS, type VerifiedTx } from "@staq/chains";
import type { QuoteRow, StoredRule } from "../db/repos.ts";
import { quote, type QuoteAdapter, type QuoteOracle, type QuoteRepos } from "./quote.ts";
import { RETRYABLE_SKIPS } from "./retryable.ts";
import type { IndexBuying } from "./stocks.ts";

const WALLET = getAddress("0x2222222222222222222222222222222222222222");
const TX: Hash = `0x${"ab".repeat(32)}`;
const CHAIN_ID = 8453;
const GAS_BUFFER = 2_000_000_000_000_000n; // 0.002 ETH
const ETH_PRICE_USD_MICROS = 3_000_000_000n; // $3,000

const USDC = TOKENS.USDC.address as Address;
const WETH = TOKENS.WETH.address as Address;
const ETH = TOKENS.ETH.address as Address;

const assets: AssetSpec[] = [TOKENS.USDC, TOKENS.USDT, TOKENS.WETH, TOKENS.ETH];

/** Fixed prices: USDC at par, ETH and WETH at $3,000. */
const oracle: QuoteOracle = {
  async usdValueOf(token, amount) {
    if (token === USDC) return amount;
    if (token === WETH || token === ETH) return (amount * ETH_PRICE_USD_MICROS) / 10n ** 18n;
    return skip("unpriceable");
  },
  async amountFor(token, usdMicros) {
    if (token === USDC) return usdMicros;
    if (token === WETH || token === ETH) return (usdMicros * 10n ** 18n) / ETH_PRICE_USD_MICROS;
    return skip("unpriceable");
  },
  sources: () => ["test:fixed"],
};

const verifiedTx: VerifiedTx = {
  txHash: TX,
  chainId: CHAIN_ID,
  wallet: WALLET,
  blockNumber: 1n,
  deltas: [{ token: USDC, delta: -200_000_000n }],
  touched: [],
};

function makeAdapter(overrides: Partial<QuoteAdapter> = {}): QuoteAdapter {
  return {
    chainId: CHAIN_ID,
    assets,
    fundingAssets: assets,
    ref: (txHash) => computeRef(CHAIN_ID, txHash),
    verifySourceTx: async () => verifiedTx,
    valueTrade: async () => 200_000_000n as UsdMicros, // $200 trade
    balances: async () => new Map<Address, bigint>(),
    oracleAt: () => oracle,
    ...overrides,
  };
}

function makeRepos(rule?: StoredRule) {
  const quotes = new Map<string, QuoteRow>();
  const repos: QuoteRepos = {
    async findQuote(ref) {
      return quotes.get(ref);
    },
    async latestRule() {
      return rule;
    },
    async upsertQuote(row) {
      const held = quotes.get(row.ref);
      const sameWallet = held?.wallet.toLowerCase() === row.wallet.toLowerCase();
      const replaceable =
        held?.decision === "skip" &&
        (sameWallet ? RETRYABLE_SKIPS.includes(held.skipReason ?? "") : row.decision === "allocate");
      if (held === undefined || replaceable) quotes.set(row.ref, row);
      return quotes.get(row.ref)!;
    },
  };
  return { repos, quotes };
}

const percentRule: StoredRule = {
  wallet: WALLET,
  version: 3,
  mode: "percent",
  enabled: true,
  rateBps: 1_000n, // 10%
  types: ["buy", "sell", "send"],
};

const deps = (adapter: QuoteAdapter, repos: QuoteRepos) => ({
  adapter,
  repos,
  minGasBufferWei: GAS_BUFFER,
  maxPerTxUsdMicros: 1_000_000_000n, // $1,000
});

test("a $200 buy at 10% saves $20 of USDC", async () => {
  const { repos } = makeRepos(percentRule);
  const adapter = makeAdapter({
    balances: async () => new Map([[USDC, 500_000_000n]]),
  });

  const decision = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));

  assert.equal(decision.decision, "allocate");
  if (decision.decision !== "allocate") return;
  assert.equal(decision.token, USDC);
  assert.equal(decision.amount, 20_000_000n); // 20 USDC, 6 decimals
  assert.equal(decision.allocUsdMicros, 20_000_000n);
  assert.equal(decision.ruleVersion, 3);
});

test("falling back to WETH converts into 18 decimals, not micro-dollars", async () => {
  // The bug this pins down: returning the USD micro amount as a token amount
  // would send 0.00000000002 WETH instead of 0.00666 WETH.
  //
  // WETH cannot fund a save in the shipped configuration, so this passes a
  // wider funding list on purpose. The conversion is still live code, and a
  // guard that only runs when a product decision happens to reach it is a
  // guard that comes back to bite whoever reverses that decision.
  const { repos } = makeRepos(percentRule);
  const adapter = makeAdapter({
    fundingAssets: assets,
    balances: async () => new Map([[USDC, 0n], [WETH, 10n ** 18n]]),
  });

  const decision = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));

  assert.equal(decision.decision, "allocate");
  if (decision.decision !== "allocate") return;
  assert.equal(decision.token, WETH);
  // $20 at $3,000/ETH = 0.006666… WETH
  assert.equal(decision.amount, 6_666_666_666_666_666n);
});

test("the same transaction quoted twice returns the identical decision", async () => {
  const { repos, quotes } = makeRepos(percentRule);
  let verifyCalls = 0;
  const adapter = makeAdapter({
    balances: async () => new Map([[USDC, 500_000_000n]]),
    verifySourceTx: async () => {
      verifyCalls += 1;
      return verifiedTx;
    },
  });

  const first = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));
  const second = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));

  assert.deepEqual(second, first);
  assert.equal(quotes.size, 1);
  // The second call was served from the audit row, not recomputed at a new price.
  assert.equal(verifyCalls, 1);
});

test("the ref is deterministic across processes, not time-based", async () => {
  const { repos } = makeRepos(percentRule);
  const adapter = makeAdapter({ balances: async () => new Map([[USDC, 500_000_000n]]) });

  const decision = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));
  assert.equal(decision.ref, computeRef(CHAIN_ID, TX));
});

test("no rule means no allocation", async () => {
  const { repos } = makeRepos(undefined);
  const decision = await quote(
    { wallet: WALLET, txHash: TX, chainId: CHAIN_ID },
    deps(makeAdapter(), repos)
  );
  assert.equal(decision.decision, "skip");
  assert.equal((decision as { reason: string }).reason, "no_rule");
});

test("a disabled rule means no allocation", async () => {
  const { repos } = makeRepos({ ...percentRule, enabled: false });
  const decision = await quote(
    { wallet: WALLET, txHash: TX, chainId: CHAIN_ID },
    deps(makeAdapter(), repos)
  );
  assert.equal((decision as { reason: string }).reason, "disabled");
});

test("a STAQ transaction is skipped, so a save cannot trigger a save", async () => {
  const { repos } = makeRepos(percentRule);
  const adapter = makeAdapter({ verifySourceTx: async () => skip("staq_tx") as Skip });

  const decision = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));
  assert.equal((decision as { reason: string }).reason, "staq_tx");
});

test("an unpriceable trade is skipped rather than estimated", async () => {
  const { repos } = makeRepos(percentRule);
  const adapter = makeAdapter({ valueTrade: async () => skip("unpriceable") });

  const decision = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));
  assert.equal((decision as { reason: string }).reason, "unpriceable");
});

test("insufficient balance is a skip, never a partial save", async () => {
  const { repos } = makeRepos(percentRule);
  const adapter = makeAdapter({
    balances: async () => new Map([[USDC, 19_999_999n]]), // one micro-dollar short
  });

  const decision = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));
  assert.equal((decision as { reason: string }).reason, "insufficient_balance");
});

test("native ETH keeps the gas buffer", async () => {
  const { repos } = makeRepos(percentRule);
  const required = (20_000_000n * 10n ** 18n) / ETH_PRICE_USD_MICROS;

  // Same reasoning as the WETH test: native ETH cannot fund a save today, and
  // the buffer rule is still the thing standing between a user and a wallet
  // with no gas.
  const tooTight = makeAdapter({
    fundingAssets: assets,
    balances: async () => new Map([[ETH, required + GAS_BUFFER - 1n]]),
  });
  const skipped = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(tooTight, repos));
  assert.equal((skipped as { reason: string }).reason, "insufficient_balance");

  const { repos: repos2 } = makeRepos(percentRule);
  const enough = makeAdapter({
    fundingAssets: assets,
    balances: async () => new Map([[ETH, required + GAS_BUFFER]]),
  });
  const allocated = await quote(
    { wallet: WALLET, txHash: TX, chainId: CHAIN_ID },
    deps(enough, repos2)
  );
  assert.equal(allocated.decision, "allocate");
  if (allocated.decision !== "allocate") return;
  assert.equal(allocated.token, ETH);
  assert.equal(allocated.amount, required);
});

test("a wrong chain id is refused even if the adapter would answer", async () => {
  const { repos } = makeRepos(percentRule);
  const decision = await quote(
    { wallet: WALLET, txHash: TX, chainId: 1 },
    deps(makeAdapter(), repos)
  );
  assert.equal((decision as { reason: string }).reason, "unsupported_chain");
});

test("an allocation above the per-transaction cap is refused", async () => {
  const { repos } = makeRepos({ ...percentRule, rateBps: 5_000n }); // 50%
  const adapter = makeAdapter({
    valueTrade: async () => 10_000_000_000n as UsdMicros, // $10,000 trade -> $5,000 save
    balances: async () => new Map([[USDC, 100_000_000_000n]]),
  });

  const decision = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));
  assert.equal(decision.decision, "skip");
  assert.equal((decision as { detail?: string }).detail, "allocation exceeds the per-transaction cap");
});

test("a dust-sized save is skipped", async () => {
  const { repos } = makeRepos(percentRule);
  const adapter = makeAdapter({
    valueTrade: async () => 50_000n as UsdMicros, // $0.05 trade -> $0.005 save
    balances: async () => new Map([[USDC, 500_000_000n]]),
  });

  const decision = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));
  assert.equal((decision as { reason: string }).reason, "dust");
});

test("a skip is recorded in the audit trail too, not only allocations", async () => {
  const { repos, quotes } = makeRepos(percentRule);
  const adapter = makeAdapter({ valueTrade: async () => skip("unpriceable") });

  await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));

  const row = quotes.get(computeRef(CHAIN_ID, TX));
  assert.equal(row?.decision, "skip");
  assert.equal(row?.skipReason, "unpriceable");
});

test("a save into a reserve with no contract is skipped, and recorded as such", async () => {
  const { repos, quotes } = makeRepos(percentRule);
  const adapter = makeAdapter({ balances: async () => new Map([[USDC, 500_000_000n]]) });
  const reserve = getAddress("0x3333333333333333333333333333333333333333");

  const decision = await quote(
    { wallet: WALLET, txHash: TX, chainId: CHAIN_ID },
    { ...deps(adapter, repos), resolveReserve: async () => reserve, isDeployed: async () => false }
  );

  assert.equal(decision.decision, "skip");
  assert.equal((decision as { reason: string }).reason, "not_deployed");
  assert.equal(quotes.get(computeRef(CHAIN_ID, TX))?.skipReason, "not_deployed");
});

test("an activated reserve is quoted normally", async () => {
  const { repos } = makeRepos(percentRule);
  const adapter = makeAdapter({ balances: async () => new Map([[USDC, 500_000_000n]]) });
  const reserve = getAddress("0x3333333333333333333333333333333333333333");

  const decision = await quote(
    { wallet: WALLET, txHash: TX, chainId: CHAIN_ID },
    { ...deps(adapter, repos), resolveReserve: async () => reserve, isDeployed: async () => true }
  );

  assert.equal(decision.decision, "allocate");
});

test("a cached quote is not handed to a different wallet asking about the same trade", async () => {
  const { repos } = makeRepos(percentRule);
  const adapter = makeAdapter({ balances: async () => new Map([[USDC, 500_000_000n]]) });
  const other = getAddress("0x4444444444444444444444444444444444444444");

  const first = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));
  assert.equal(first.decision, "allocate");

  const second = await quote({ wallet: other, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));
  assert.equal(second.decision, "skip");
  assert.equal((second as { reason: string }).reason, "not_wallet_tx");

  // And the original wallet still gets its original answer.
  const again = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, deps(adapter, repos));
  assert.deepEqual(again, first);
});

const MAG7 = getAddress("0x4A2F6e708868d503fd6401c24Dd13Bb44136591f");
const RESERVE = getAddress("0x3333333333333333333333333333333333333333");
const halfStocksRule: StoredRule = { ...percentRule, split: { morphoBps: 5_000n, stocksBps: 5_000n } };

function indexBuying(asked: string[] = []): IndexBuying {
  return {
    index: MAG7,
    salt: "0x01a4ad621911ca1c49dadae9d77ec1fe5fd0eada3671ebad0aa27b75fdaf4e34",
    chain: {
      indexBuyMinimum: async () => 2_760_078n,
      buyAllowance: async () => ({ usdcToPermit2: 10n ** 12n, permit2ToRouter: 10n ** 12n, permit2ExpiresAt: 4_000_000_000 }),
      staqIndexPool: async (index) => ({
        index,
        key: { currency0: index, currency1: USDC, fee: 0, tickSpacing: 1, hooks: getAddress("0x2Fd0ba044Faa96A9d1B0f010C0Dac3F696aA2888") },
        zeroForOne: false,
      }),
      quoteIndexBuy: async (_pool, amountIn) => {
        asked.push(`quote ${amountIn}`);
        return { amountOut: amountIn * 10n ** 11n, gasLimit: 7_000_000n };
      },
      indexNav: async () => ({ navPerShareE18: 10n ** 19n, complete: true }),
    },
  };
}

function withWaiting(repos: QuoteRepos, waiting: bigint, reads: string[] = []): QuoteRepos {
  return {
    ...repos,
    async waitingForStocks(wallet) {
      reads.push(wallet);
      return waiting;
    },
  };
}

const splitDeps = (adapter: QuoteAdapter, repos: QuoteRepos, buying?: IndexBuying) => ({
  ...deps(adapter, repos),
  resolveReserve: async () => RESERVE,
  now: () => 1_795_000_000n,
  ...(buying === undefined ? {} : { indexBuying: buying }),
});

test("a half-stocks rule buys the index with part of the save and allocates the rest", async () => {
  const { repos } = makeRepos(halfStocksRule);
  const adapter = makeAdapter({ balances: async () => new Map([[USDC, 500_000_000n]]) });

  const decision = await quote(
    { wallet: WALLET, txHash: TX, chainId: CHAIN_ID },
    splitDeps(adapter, withWaiting(repos, 3_000_000n), indexBuying())
  );

  assert.equal(decision.decision, "allocate");
  if (decision.decision !== "allocate") return;
  assert.equal(decision.allocUsdMicros, 20_000_000n);
  assert.equal(decision.amount, 7_000_000n);
  assert.equal(decision.stocks?.shareOfSave, 10_000_000n);
  assert.equal(decision.stocks?.waitingBefore, 3_000_000n);
  assert.equal(decision.stocks?.waitingAfter, 0n);
  assert.equal(decision.stocks?.buy?.amountIn, 13_000_000n);
  assert.equal(decision.stocks!.buy!.amountIn + decision.amount, decision.allocUsdMicros);
});

test("the same trade quoted twice returns the same buy, without asking Bankr again", async () => {
  const { repos } = makeRepos(halfStocksRule);
  const asked: string[] = [];
  const adapter = makeAdapter({ balances: async () => new Map([[USDC, 500_000_000n]]) });
  const run = () =>
    quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, splitDeps(adapter, withWaiting(repos, 0n), indexBuying(asked)));

  const first = await run();
  const second = await run();
  assert.deepEqual(second, first);
  assert.deepEqual(asked, ["quote 10000000"]);
});

test("with no STAQ index set, a split rule saves everything as USDC and its stocks share waits", async () => {
  const { repos } = makeRepos(halfStocksRule);
  const adapter = makeAdapter({ balances: async () => new Map([[USDC, 500_000_000n]]) });

  const decision = await quote({ wallet: WALLET, txHash: TX, chainId: CHAIN_ID }, splitDeps(adapter, withWaiting(repos, 0n)));

  assert.equal(decision.decision, "allocate");
  if (decision.decision !== "allocate") return;
  assert.equal(decision.amount, 20_000_000n);
  assert.deepEqual(decision.stocks, {
    shareOfSave: 10_000_000n,
    waitingBefore: 0n,
    waitingAfter: 10_000_000n,
    notBuying: { reason: "no_index" },
  });
});

test("an all-Morpho rule quotes exactly as before and never reads what waits", async () => {
  const { repos } = makeRepos(percentRule);
  const reads: string[] = [];
  const adapter = makeAdapter({ balances: async () => new Map([[USDC, 500_000_000n]]) });

  const decision = await quote(
    { wallet: WALLET, txHash: TX, chainId: CHAIN_ID },
    splitDeps(adapter, withWaiting(repos, 7_000_000n, reads), indexBuying())
  );

  assert.equal(decision.decision, "allocate");
  if (decision.decision !== "allocate") return;
  assert.equal(decision.amount, 20_000_000n);
  assert.equal("stocks" in decision, false);
  assert.deepEqual(reads, []);
});

const funded = async () => new Map([[USDC, 500_000_000n]]);
const askAgain = { wallet: WALLET, txHash: TX, chainId: CHAIN_ID };

for (const [reason, blocked] of [
  ["tx_pending", { verifySourceTx: async () => skip("tx_pending") }],
  ["unpriceable", { valueTrade: async () => skip("unpriceable") }],
  ["insufficient_balance", { balances: async () => new Map<Address, bigint>() }],
  ["not_wallet_tx", { verifySourceTx: async () => skip("not_wallet_tx") }],
] as const) {
  test(`a trade skipped as ${reason} saves once the cause has passed`, async () => {
    const { repos, quotes } = makeRepos(percentRule);
    const first = await quote(askAgain, deps(makeAdapter({ balances: funded, ...blocked }), repos));
    assert.equal((first as { reason: string }).reason, reason);

    const second = await quote(askAgain, deps(makeAdapter({ balances: funded }), repos));
    assert.equal(second.decision, "allocate");
    assert.equal(quotes.get(computeRef(CHAIN_ID, TX))?.decision, "allocate");
  });
}

test("a trade made while saving was paused stays skipped after it is switched back on", async () => {
  let rule: StoredRule = { ...percentRule, enabled: false };
  const { repos } = makeRepos();
  const changing = { ...repos, latestRule: async () => rule };
  await quote(askAgain, deps(makeAdapter({ balances: funded }), changing));

  rule = percentRule;
  const later = await quote(askAgain, deps(makeAdapter({ balances: funded }), changing));
  assert.equal((later as { reason: string }).reason, "disabled");
});

test("a stranger quoting the trade first cannot stop its owner's save", async () => {
  const { repos } = makeRepos(percentRule);
  const stranger = getAddress("0x9999999999999999999999999999999999999999");
  const refused = makeAdapter({ verifySourceTx: async () => skip("not_wallet_tx") });
  await quote({ ...askAgain, wallet: stranger }, deps(refused, repos));

  const own = await quote(askAgain, deps(makeAdapter({ balances: funded }), repos));
  assert.equal(own.decision, "allocate");
});

test("two first quotes at once both answer with the one that was stored", async () => {
  const { repos } = makeRepos(percentRule);
  const at = (value: bigint) => makeAdapter({ balances: funded, valueTrade: async () => value as UsdMicros });
  const [a, b] = await Promise.all([
    quote(askAgain, deps(at(200_000_000n), repos)),
    quote(askAgain, deps(at(100_000_000n), repos)),
  ]);
  assert.deepEqual(a, b);
});
