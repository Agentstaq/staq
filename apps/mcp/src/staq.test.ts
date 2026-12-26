import { strict as assert } from "node:assert";
import { test } from "node:test";
import { decodeFunctionData, erc20Abi, getAddress, parseAbi, type Address, type Hash } from "viem";
import { ALL_MORPHO, isSkip, skip, type Rule, type UntrustedQuote } from "@staq/core";
import { parseRuleMessage } from "../../api/src/auth/message.ts";
import { ApiRefusal, type Quote, type StaqApi, type StoredRule } from "./api.ts";
import { reserveAbi, type Call } from "./calls.ts";
import { tradeRef, type Account, type Chain, type Simulation, type Trade, type TxOutcome } from "./chain.ts";
import { ROUTER, type SwapPlan, type SwapRefusal } from "@staq/swap";
import { HUB, USDC, VAULT } from "./pins.ts";
import type { NextStep, Reply } from "./reply.ts";
import { Staq } from "./staq.ts";
import type { SwapInput } from "./swaps.ts";

const WALLET = getAddress("0x1111111111111111111111111111111111111111");
const RESERVE = getAddress("0x2222222222222222222222222222222222222222");
const ATTACKER = getAddress("0x6666666666666666666666666666666666666666");
const TRADE: Hash = `0x${"a".repeat(64)}`;
const OTHER_TRADE: Hash = `0x${"b".repeat(64)}`;
const SENT: Hash = `0x${"c".repeat(64)}`;
const dollars = (amount: number) => BigInt(Math.round(amount * 1_000_000));

const hubAbi = parseAbi(["function allocate(address token, uint256 amount, bytes32 ref)"]);
const tenPercent: Rule = { mode: "percent", enabled: true, rateBps: 1_000n, types: ["buy", "sell", "send"], split: ALL_MORPHO };

function account(changes: Partial<Account> = {}, savings: Partial<Account["savings"]> = {}): Account {
  return {
    wallet: WALLET,
    reserve: RESERVE,
    open: true,
    walletUsdc: dollars(1_000),
    walletEth: 1n,
    budget: dollars(50),
    ...changes,
    savings: { idleUsdc: 0n, shares: 0n, vaultValue: 0n, vaultLiquid: 0n, principal: 0n, feeBps: 1_000n, others: [], ...savings },
  };
}

function quoteOf(changes: Partial<UntrustedQuote> = {}): UntrustedQuote {
  return {
    decision: "allocate",
    ref: tradeRef(TRADE),
    token: USDC,
    amount: "10000000",
    to: RESERVE,
    txType: "buy",
    allocUsdMicros: "10000000",
    ruleVersion: "3",
    ...changes,
  };
}

const NOTHING_HAPPENED = {
  status: "success",
  saves: [],
  withdrawnUsdc: 0n,
  withdrewOther: false,
  invested: 0n,
  savedBySwap: 0n,
  stocksSaved: 0n,
  swapFee: 0n,
  received: {},
} as const satisfies TxOutcome;

interface World {
  account?: Account;
  stored?: StoredRule | undefined;
  quote?: UntrustedQuote | Quote;
  missed?: { tradeTx: Hash; quote: UntrustedQuote }[];
  trade?: Trade | ReturnType<typeof skip>;
  saved?: readonly Hash[];
  simulate?: (calls: readonly Call[]) => Simulation;
  outcome?: TxOutcome;
  swap?: (request: SwapAsk) => SwapPlan | SwapRefusal;
}

type SwapAsk = Parameters<Chain["planSwap"]>[0];

function swapPlan(changes: Partial<SwapPlan> = {}): SwapPlan {
  return {
    kind: "swap",
    from: "USDC",
    to: "ETH",
    amountIn: dollars(100),
    expectedOut: 59_000_000_000_000_000n,
    minimumOut: 58_410_000_000_000_000n,
    fee: dollars(0.5),
    saved: dollars(10),
    priceGapBps: 0n,
    keptInSavings: false,
    opensSavings: false,
    reserve: RESERVE,
    calls: [{ to: ROUTER, data: "0x3593564c", value: 7n, purpose: "swap" }],
    ...changes,
  };
}

function build(world: World = {}) {
  const confirmed: Hash[] = [];
  const asked: SwapAsk[] = [];
  const stored = "stored" in world ? world.stored : { rule: tenPercent, version: 3 };
  const chain: Chain = {
    account: async () => world.account ?? account(),
    trade: async () => world.trade ?? { type: "buy", usdMicros: dollars(100), pricedByFeed: false },
    alreadySaved: async (_, ref) => (world.saved ?? []).some((tx) => tradeRef(tx) === ref),
    simulate: async (_, calls) => world.simulate?.(calls) ?? { ok: true, gasUsed: calls.map(() => 100_000n) },
    outcome: async () => world.outcome ?? NOTHING_HAPPENED,
    sharesToWithdraw: async (assets) => assets,
    planSwap: async (request) => {
      asked.push(request);
      return world.swap?.(request) ?? swapPlan();
    },
    stocks: async () => skip("unpriceable"),
  };
  const quote = world.quote ?? quoteOf();
  const api: StaqApi = {
    rule: async () => stored,
    quote: async () =>
      "quote" in quote || quote.decision === "skip"
        ? (quote as Quote)
        : { decision: "allocate", quote: quote as UntrustedQuote, ref: tradeRef(TRADE) },
    missed: async () => (world.missed ?? []).map((entry) => ({ ...entry, ref: tradeRef(entry.tradeTx) })),
    nonce: async () => "1".repeat(64),
    setRule: async () => undefined,
    confirm: async (_, tradeTx) => {
      confirmed.push(tradeTx);
    },
  };
  const now = new Date("2026-12-23T00:00:00Z");
  return { staq: new Staq(chain, api, () => now, () => `0x${"7".repeat(64)}`), api, confirmed, asked };
}

function callsOf(reply: Reply) {
  assert.equal(reply.next.do, "send_transactions", reply.say);
  return (reply.next as Extract<NextStep, { do: "send_transactions" }>).calls;
}

function savedBy(call: { to: Address; data: `0x${string}` }) {
  assert.equal(call.to, HUB);
  const [token, amount, ref] = decodeFunctionData({ abi: hubAbi, data: call.data }).args;
  assert.equal(token, USDC);
  return { amount, ref };
}

const nothingToSend = (reply: Reply) => assert.equal(reply.next.do, "done", JSON.stringify(reply.next));

test("a reported trade saves the user's percentage, tied to that trade", async () => {
  const reply = await build().staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE });
  const [first, second] = callsOf(reply);
  assert.deepEqual(savedBy(first!), { amount: dollars(10), ref: tradeRef(TRADE) });
  assert.equal(second!.to, RESERVE);
  assert.deepEqual(decodeFunctionData({ abi: reserveAbi, data: second!.data }).args, [VAULT, dollars(10)]);
  assert.equal(BigInt(first!.gas), 150_000n);
});

const lies: Record<string, Partial<UntrustedQuote>> = {
  "sends the money elsewhere": { to: ATTACKER },
  "asks for more than the rule": { amount: "10000001", allocUsdMicros: "10000001" },
  "hides the real amount": { amount: "900000000" },
  "names another token": { token: ATTACKER },
  "calls a buy a send": { txType: "send" },
  "uses an old rule": { ruleVersion: "2" },
};
for (const [lie, changes] of Object.entries(lies)) {
  test(`a STAQ API that ${lie} gets nothing sent`, async () => {
    const reply = await build({ quote: quoteOf(changes) }).staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE });
    nothingToSend(reply);
    assert.equal(reply.refused, true);
  });
}

test("a price that moved a little since the quote still saves, and a big gap does not", async () => {
  const report = (usd: number) =>
    build({ trade: { type: "buy", usdMicros: dollars(usd), pricedByFeed: true } }).staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE });
  assert.equal((await report(97)).next.do, "send_transactions");
  nothingToSend(await report(90));
});

test("a trade that already saved is never saved twice", async () => {
  nothingToSend(await build({ saved: [TRADE] }).staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE }));
});

test("the stored rule wins over a percentage an agent passes in", async () => {
  const reply = await build().staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE, percent: 50 });
  assert.equal(savedBy(callsOf(reply)[0]!).amount, dollars(10));
});

test("a paused rule cannot be overridden by a percentage an agent passes in", async () => {
  const stored = { rule: { ...tenPercent, enabled: false }, version: 3 };
  nothingToSend(await build({ stored }).staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE, percent: 50 }));
});

test("without a stored rule, the remembered percentage is applied to what the chain shows", async () => {
  const reply = await build({ stored: undefined }).staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE, percent: 2.5 });
  assert.equal(savedBy(callsOf(reply)[0]!).amount, dollars(2.5));
});

test("a fixed save is never bigger than the trade", async () => {
  const world = { stored: undefined, trade: { type: "buy" as const, usdMicros: dollars(3), pricedByFeed: false } };
  nothingToSend(await build(world).staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE, dollarsPerTrade: 5 }));
});

test("an unconfirmed trade is asked about again, with the remembered rule kept", async () => {
  const { staq } = build({ stored: undefined, trade: skip("tx_pending") });
  const { next } = await staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE, percent: 5 });
  assert.equal(next.do, "call_tool");
  assert.equal(next.do === "call_tool" && next.then.arguments.percent, 5);
});

test("a spent budget asks the user instead of saving less", async () => {
  const reply = await build({ account: account({ budget: dollars(9) }) }).staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE });
  assert.equal(reply.next.do, "ask_user");
});

test("savings meant for stocks are not put in the vault", async () => {
  const stored = { rule: { ...tenPercent, split: { morphoBps: 5_000n, stocksBps: 5_000n } }, version: 3 };
  assert.equal(callsOf(await build({ stored }).staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE })).length, 1);
});

test("a vault that refuses deposits does not stop the save", async () => {
  const simulate = (calls: readonly Call[]): Simulation =>
    calls.length === 2 ? { ok: false, failedAt: 1, reason: "paused" } : { ok: true, gasUsed: [1n] };
  const calls = callsOf(await build({ simulate }).staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE }));
  assert.deepEqual(calls.map((call) => call.to), [HUB]);
});

test("a call that would fail is explained and never returned", async () => {
  const simulate = (): Simulation => ({ ok: false, failedAt: 0, reason: "blocked address" });
  const reply = await build({ simulate }).staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE });
  nothingToSend(reply);
  assert.match(reply.say, /blocked address/);
});

test("missed trades are separate saves, within the budget, skipping any that fail a check", async () => {
  const smaller = { amount: "5000000", allocUsdMicros: "5000000" };
  const missed = [
    { tradeTx: TRADE, quote: quoteOf(smaller) },
    { tradeTx: OTHER_TRADE, quote: quoteOf({ ...smaller, to: ATTACKER }) },
    { tradeTx: SENT, quote: quoteOf(smaller) },
  ];
  const reply = await build({ missed }).staq.reportTrade({ wallet: WALLET });
  assert.deepEqual(callsOf(reply).map((call) => savedBy(call).ref), [tradeRef(TRADE), tradeRef(SENT)]);
  assert.equal(reply.next.do === "send_transactions" && reply.next.canBatch, false);
  const tight = await build({ missed, account: account({ budget: dollars(7) }) }).staq.reportTrade({ wallet: WALLET });
  assert.equal(callsOf(tight).length, 1);
});

test("setup needs the user's yes, then asks only for what is missing", async () => {
  const fresh = account({ open: false, budget: 0n });
  const input = { wallet: WALLET, percent: 10, budgetUsd: 50 };
  assert.equal((await build({ stored: undefined, account: fresh }).staq.setup(input)).next.do, "ask_user");
  const agreed = { ...input, userAgreed: true };
  const [approval, opening] = callsOf(await build({ stored: undefined, account: fresh }).staq.setup(agreed));
  assert.deepEqual(decodeFunctionData({ abi: erc20Abi, data: approval!.data }).args, [HUB, dollars(50)]);
  assert.equal(savedBy(opening!).amount, 1n);
  const funded = account({ budget: dollars(50) - 1n });
  assert.equal((await build({ stored: undefined, account: funded }).staq.setup(agreed)).next.do, "sign_message");
  assert.equal((await build({ account: funded }).staq.setup(agreed)).next.do, "done");
});

test("the message to sign is one the STAQ API reads back as the same rule", async () => {
  const terms = { wallet: WALLET, dollarsPerTrade: 1.25, tradeTypes: ["send", "buy"] as const, userAgreed: true };
  const { next } = await build({ stored: undefined }).staq.setup(terms);
  assert.equal(next.do, "sign_message");
  const parsed = parseRuleMessage(next.do === "sign_message" ? next.message : "");
  assert.ok(!isSkip(parsed));
  assert.deepEqual(parsed.rule, { mode: "fixed", enabled: true, fixedUsdMicros: 1_250_000n, types: ["buy", "send"], split: ALL_MORPHO });
});

test("changing only the budget keeps the rule and its stocks share", async () => {
  const rule: Rule = { ...tenPercent, split: { morphoBps: 6_000n, stocksBps: 4_000n } };
  const { staq } = build({ stored: { rule, version: 3 } });
  assert.equal((await staq.setup({ wallet: WALLET, userAgreed: true })).next.do, "done");
  const changed = await staq.setup({ wallet: WALLET, percent: 20, userAgreed: true });
  assert.match(changed.next.do === "sign_message" ? changed.next.message : "", /Rate: 2000 bps[\s\S]*morpho=6000,stocks=4000/);
});

test("a failed or pending setup transaction is never sent again blindly", async () => {
  const input = { wallet: WALLET, percent: 10, budgetUsd: 50, userAgreed: true, sentTxHashes: [SENT] };
  const pending = await build({ outcome: { status: "pending" } }).staq.setup(input);
  assert.deepEqual(pending.next.do === "call_tool" && pending.next.then.arguments.sentTxHashes, [SENT]);
  nothingToSend(await build({ outcome: { status: "failed" } }).staq.setup(input));
});

test("out of bounds rules and budgets are refused in plain words", async () => {
  const { staq } = build();
  assert.match((await staq.plan({ percent: 51 })).say, /0\.01% to 50%/);
  assert.match((await staq.plan({ percent: 10, budgetUsd: 20_000 })).say, /\$1 and \$10,000/);
  assert.match((await staq.plan({ percent: 10, dollarsPerTrade: 1 })).say, /not both/);
  assert.match((await staq.plan({ percent: 30 })).say, /big slice/);
});

test("saving now adds to the budget only when it is too small", async () => {
  const within = callsOf(await build().staq.saveNow({ wallet: WALLET, amountUsd: 0.5 }));
  assert.deepEqual(within.map((call) => call.to), [HUB]);
  const [approval, saving] = callsOf(await build().staq.saveNow({ wallet: WALLET, amountUsd: 100 }));
  assert.deepEqual(decodeFunctionData({ abi: erc20Abi, data: approval!.data }).args, [HUB, dollars(150)]);
  assert.equal(savedBy(saving!).amount, dollars(100));
});

test("withdrawing only ever calls the user's own savings account, and works with no ETH showing", async () => {
  const savings = { idleUsdc: dollars(5), shares: dollars(100), vaultValue: dollars(110), vaultLiquid: dollars(110), principal: dollars(100) };
  const { staq } = build({ account: account({ walletEth: 0n }, savings) });
  const all = await staq.claim({ wallet: WALLET, everything: true });
  assert.match(all.say, /\$114\.00.*\$1\.00.*no ETH/);
  const some = await staq.claim({ wallet: WALLET, amountUsd: 20 });
  for (const call of [...callsOf(all), ...callsOf(some)]) assert.equal(call.to, RESERVE);
  const [redeem, claim] = callsOf(some).map((call) => decodeFunctionData({ abi: parseAbi(["function redeemFromVault(address,uint256)", "function claim(address,uint256)"]), data: call.data }));
  assert.ok(redeem!.args[1] >= dollars(15) && redeem!.args[1] < dollars(15.2));
  assert.deepEqual(claim!.args, [USDC, dollars(20)]);
});

test("a vault short of cash offers what it can pay now", async () => {
  const savings = { idleUsdc: dollars(5), shares: dollars(100), vaultValue: dollars(100), vaultLiquid: dollars(30), principal: dollars(100) };
  const { next } = await build({ account: account({}, savings) }).staq.claim({ wallet: WALLET, everything: true });
  assert.equal(next.do === "ask_user" && next.then?.arguments.amountUsd, 35);
});

test("stopping zeroes the budget first, then pauses the rule", async () => {
  const [call] = callsOf(await build().staq.stop({ wallet: WALLET }));
  assert.deepEqual(decodeFunctionData({ abi: erc20Abi, data: call!.data }).args, [HUB, 0n]);
  const { next } = await build({ account: account({ budget: 0n }) }).staq.stop({ wallet: WALLET });
  assert.match(next.do === "sign_message" ? next.message : "", /Enabled: false/);
});

test("a finished save is confirmed with STAQ, and only for the trade it names", async () => {
  const saves = [{ ref: tradeRef(TRADE), amount: dollars(10) }];
  const outcome: TxOutcome = { ...NOTHING_HAPPENED, saves };
  const { staq, confirmed } = build({ outcome });
  const reply = await staq.submit({ wallet: WALLET, txHashes: [SENT], tradeTxHashes: [TRADE, OTHER_TRADE] });
  assert.match(reply.say, /Saved \$10\.00/);
  assert.deepEqual(confirmed, [TRADE]);
});

test("a transaction with nothing of STAQ's in it is not called a save", async () => {
  assert.equal((await build().staq.submit({ wallet: WALLET, txHashes: [SENT] })).refused, true);
});

test("a rejected signature is explained, and an outage is not blamed on it", async () => {
  const { staq, api } = build();
  const input = { wallet: WALLET, message: "x", signature: "0x01" as const };
  api.setRule = async () => Promise.reject(new ApiRefusal(401, "bad_signature"));
  assert.match((await staq.submit(input)).say, /didn't accept/);
  api.setRule = async () => Promise.reject(new ApiRefusal(503, "down"));
  await assert.rejects(staq.submit(input));
});

const buyEth = { wallet: WALLET, from: "USDC", to: "ETH", amountUsd: 100 } as const;

test("a swap is quoted first, and sent only with the user's yes and the quoted minimum", async () => {
  const { staq, asked } = build();
  const quote = await staq.swap({ ...buyEth, userAgreed: true });
  assert.equal(quote.next.do, "ask_user");
  assert.match(quote.say, /\$0\.50 is STAQ's 0\.5% swap fee and \$10\.00 goes into the user's savings/);
  const agreed = (quote.next as Extract<NextStep, { do: "ask_user" }>).then!.arguments;
  assert.deepEqual([agreed.amount, agreed.atLeast, agreed.savePercent], ["100", "0.05841", 10]);

  const [call] = callsOf(await staq.swap(agreed as never));
  assert.deepEqual([call!.to, call!.value], [ROUTER, "0x7"]);
  assert.equal(asked[0]!.atLeast, undefined);
  assert.equal(asked[1]!.atLeast, 58_410_000_000_000_000n);
  assert.deepEqual(asked[1]!.amount, { units: dollars(100) });
});

test("a price that moved after the yes is asked about again, never sent", async () => {
  const { staq } = build({ swap: (request) => (request.atLeast === undefined ? swapPlan() : { kind: "refused", reason: "price_moved" }) });
  const reply = await staq.swap({ ...buyEth, atLeast: "0.06", userAgreed: true });
  assert.equal(reply.next.do, "ask_user");
  assert.match(reply.say, /price moved/);
});

test("a swap saves by the user's rule unless they choose otherwise for it", async () => {
  const savingFor = async (world: World, input: object) => {
    const { staq, asked } = build(world);
    await staq.swap({ ...buyEth, ...input });
    return asked[0]?.saving;
  };
  const rule = (changes: Partial<Rule>) => ({ stored: { rule: { ...tenPercent, ...changes } as Rule, version: 3 } });
  assert.deepEqual(await savingFor({}, {}), { bps: 1_000n });
  assert.deepEqual(await savingFor({}, { savePercent: 25 }), { bps: 2_500n });
  assert.equal(await savingFor({}, { savePercent: 0 }), undefined);
  assert.equal(await savingFor(rule({ enabled: false }), {}), undefined);
  assert.equal(await savingFor(rule({ types: ["sell"] }), {}), undefined);
  assert.deepEqual(await savingFor(rule({ mode: "fixed", fixedUsdMicros: dollars(3) } as Partial<Rule>), {}), { usdc: dollars(3) });
  assert.equal(await savingFor({ stored: undefined }, {}), undefined);
});

test("swaps that can't be made are explained in plain words", async () => {
  const refusedAs = async (reason: SwapRefusal["reason"]) => (await build({ swap: () => ({ kind: "refused", reason }) }).staq.swap(buyEth)).say;
  assert.match(await refusedAs("stocks_price_stale"), /no fresh price/);
  assert.match(await refusedAs("bad_price"), /3% worse/);
  assert.match((await build().staq.swap({ ...buyEth, amount: "5" })).say, /either amount/);
  assert.match((await build().staq.swap({ ...buyEth, amountUsd: undefined, amount: "1e3" })).say, /plain number/);
});

test("a swap that would fail when tested is never returned", async () => {
  const { staq } = build({ simulate: () => ({ ok: false, failedAt: 0, reason: "V3TooLittleReceived" }) });
  nothingToSend(await staq.swap({ ...buyEth, atLeast: "0.05", userAgreed: true }));
});

test("a finished swap reports what arrived, the fee and the slice saved", async () => {
  const outcome: TxOutcome = {
    ...NOTHING_HAPPENED,
    savedBySwap: dollars(10),
    swapFee: dollars(0.5),
    received: { ETH: 59_012_345_678_901_234n },
  };
  const { say } = await build({ outcome }).staq.submit({ wallet: WALLET, txHashes: [SENT] });
  assert.match(say, /0\.0590123 ETH arrived in the wallet\. STAQ's fee was \$0\.50\. Saved \$10\.00\./);
});

test("the view-only answer holds no step, call or message", async () => {
  const reply = await build().staq.viewOnlyStatus({ wallet: WALLET });
  assert.deepEqual(reply.next, { do: "done" });
  assert.match(reply.say, /\$0\.00 in USDC savings.*save 10%/);
  assert.doesNotMatch(reply.say, /staq_|setup|approve/);
});

const paused = { stored: { rule: { ...tenPercent, enabled: false }, version: 3 } };
const fixedRule = (amount: number) => ({
  stored: { rule: { mode: "fixed", enabled: true, fixedUsdMicros: dollars(amount), types: ["buy", "sell"], split: ALL_MORPHO } as Rule, version: 1 },
});
const argumentsAfterYes = (reply: Reply) => (reply.next as Extract<NextStep, { do: "ask_user" }>).then!.arguments;

test("a paused rule is never reported as on to a wallet that can't sign, and nothing is sent first", async () => {
  const setup = { wallet: WALLET, percent: 10, budgetUsd: 500, walletCanSign: false, userAgreed: true };
  const reply = await build(paused).staq.setup(setup);
  nothingToSend(reply);
  assert.match(reply.say, /paused.*needs a signed message/);
  const other = await build().staq.setup({ ...setup, percent: 20 });
  nothingToSend(other);
  assert.match(other.say, /already has a rule/);
  assert.match((await build().staq.setup({ ...setup, budgetUsd: 50 })).say, /Saving is on/);
});

test("finishing setup names the budget and the risk, and keeps a budget already set", async () => {
  const fresh = await build({ account: account({ open: false, budget: 0n }) }).staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE });
  assert.match(fresh.say, /total budget of \$50.*vault can lose money/);
  assert.equal(argumentsAfterYes(fresh).budgetUsd, 50);

  const world = { account: account({ open: false, budget: dollars(200) }) };
  const kept = await build(world).staq.reportTrade({ wallet: WALLET, tradeTxHash: TRADE });
  assert.match(kept.say, /\$200\.00 budget already set/);
  const calls = callsOf(await build(world).staq.setup(argumentsAfterYes(kept) as never));
  assert.deepEqual(calls.map((call) => call.to), [HUB]);
});

test("a vault short of cash never holds back stocks or idle USDC", async () => {
  const others = [{ address: ATTACKER, symbol: "DOZEN", decimals: 18, amount: 10n ** 18n }];
  const short = { shares: 5n, vaultValue: dollars(100), vaultLiquid: 0n, principal: dollars(100), others };
  const names = async (savings: Partial<Account["savings"]>) => {
    const reply = await build({ account: account({}, savings) }).staq.claim({ wallet: WALLET, everything: true });
    assert.match(reply.say, /\$100\.00 stays saved/);
    const calls = callsOf(reply);
    assert.ok(calls.every((call) => call.to === RESERVE));
    return calls.map((call) => decodeFunctionData({ abi: claims, data: call.data }).functionName);
  };
  const claims = parseAbi(["function claim(address token, uint256 amount)", "function claimAll(address[] tokens)"]);
  assert.deepEqual(await names(short), ["claimAll"]);
  assert.deepEqual(await names({ ...short, idleUsdc: dollars(7) }), ["claim", "claimAll"]);
});

test("the slice in the quote is the slice that is sent, even if the rule can't be read any more", async () => {
  const world: World = fixedRule(5);
  const quote = await build({ ...world, swap: () => swapPlan({ saved: dollars(5) }) }).staq.swap(buyEth);
  assert.equal(argumentsAfterYes(quote).saveUsd, 5);

  const later = build(world);
  later.api.rule = async () => {
    throw new Error("the API is down");
  };
  callsOf(await later.staq.swap(argumentsAfterYes(quote) as never));
  assert.deepEqual(later.asked[0]!.saving, { usdc: dollars(5) });

  nothingToSend(await later.staq.swap({ ...buyEth, atLeast: "0.05", userAgreed: true }));
  const unread = await later.staq.swap(buyEth);
  assert.match(unread.say, /rule can't be read right now, so nothing is saved/);
});

test("a quote that saves nothing, or less than asked, says so and stays that way after the yes", async () => {
  const quoteFor = (saved: number, input: Partial<SwapInput>, world: World = {}) =>
    build({ ...world, swap: () => swapPlan({ saved: dollars(saved) }) }).staq.swap({ ...buyEth, ...input } as SwapInput);

  const unopened = await quoteFor(0, { savePercent: 10 });
  assert.match(unopened.say, /Nothing is saved from this swap: opening the savings account needs a little USDC/);
  assert.equal(argumentsAfterYes(unopened).savePercent, 0);

  const afterYes = await quoteFor(0, { savePercent: 10, atLeast: "0.05", userAgreed: true });
  assert.equal(afterYes.next.do, "ask_user");
  assert.match(afterYes.say, /Nothing is saved from this swap: opening/);

  assert.match((await quoteFor(0, {}, { stored: undefined })).say, /Nothing is saved from this swap\. To save/);
  const capped = await quoteFor(4, {}, fixedRule(5));
  assert.match(capped.say, /\$4\.00 goes into the user's savings.*less than the \$5\.00 asked for/);
  assert.doesNotMatch((await quoteFor(0, { savePercent: 0 })).say, /Nothing is saved/);
});
