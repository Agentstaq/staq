import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Address, type Hash } from "viem";
import { TOKENS } from "@staq/chains";
import type { StocksPlan } from "../engine/stocks.ts";
import { createDb, type Db } from "./client.ts";
import { migrateOnce } from "./migrateOnce.ts";
import { Repos } from "./repos.ts";

const url = process.env.STAQ_TEST_DATABASE_URL;
const INDEX = getAddress("0x4A2F6e708868d503fd6401c24Dd13Bb44136591f");
const usd = (dollars: number) => BigInt(Math.round(dollars * 1_000_000));

function randomHex(bytes: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex");
}

const freshWallet = (): Address => getAddress(`0x${randomHex(20)}`);
const freshTx = (): Hash => `0x${randomHex(32).toUpperCase()}` as Hash;

async function withRepos(run: (repos: Repos, db: Db) => Promise<void>) {
  const db = createDb(url!);
  try {
    await migrateOnce(db);
    await run(new Repos(db), db);
  } finally {
    await db.end();
  }
}

const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000));

function plan(shareOfSave: bigint, buy?: bigint, deadline = nowSeconds() + 900n): StocksPlan {
  return {
    shareOfSave,
    waitingBefore: 0n,
    waitingAfter: 0n,
    ...(buy === undefined
      ? { notBuying: { reason: "below_minimum" as const, minimumBuy: 2_760_078n } }
      : {
          buy: {
            index: INDEX,
            indexSalt: "0x01a4ad621911ca1c49dadae9d77ec1fe5fd0eada3671ebad0aa27b75fdaf4e34",
            amountIn: buy,
            quotedOut: buy * 10n ** 11n,
            minAmountOut: buy * 99n * 10n ** 9n,
            to: getAddress("0x6fF5693b99212Da76ad316178A184AB56D299b43"),
            data: "0x3593564c",
            value: 0n,
            gasLimit: 7_000_000n,
            deadline,
          },
        }),
  };
}

async function quoteSave(repos: Repos, wallet: Address, stocks: StocksPlan, save = usd(10)) {
  const sourceTx = freshTx();
  await repos.upsertQuote({
    ref: `0x${randomHex(32)}` as Hash,
    wallet,
    chainId: 8453,
    sourceTx,
    ruleVersion: 1,
    txType: "buy",
    valueUsdMicros: save * 10n,
    allocUsdMicros: save,
    token: TOKENS.USDC.address,
    amount: save - (stocks.buy?.amountIn ?? 0n),
    priceSources: ["test"],
    decision: "allocate",
    stocks,
  });
  return sourceTx;
}

async function claim(repos: Repos, wallet: Address, sourceTx: Hash) {
  assert.equal(await repos.claimSave({ chainId: 8453, sourceTx, wallet, claimant: randomHex(16) }), "won");
}

async function confirm(repos: Repos, wallet: Address, sourceTx: Hash, indexBought?: bigint) {
  await claim(repos, wallet, sourceTx);
  const recorded = await repos.confirmSave({
    chainId: 8453,
    sourceTx,
    wallet,
    saveTx: freshTx(),
    ...(indexBought ? { buyTx: freshTx() } : {}),
    usdMicros: usd(10),
    ...(indexBought === undefined ? {} : { indexBought }),
  });
  assert.equal(recorded, true);
}

test("a quote's stocks plan is stored and read back exactly", { skip: !url }, async () => {
  await withRepos(async (repos) => {
    const wallet = freshWallet();
    for (const stocks of [plan(usd(5), usd(8)), plan(usd(1))]) {
      const sourceTx = await quoteSave(repos, wallet, stocks);
      const [row] = await repos.recentQuotes(wallet, 1);
      assert.equal(row?.sourceTx, sourceTx);
      assert.deepEqual(row?.stocks, stocks);
    }
  });
});

test("what waits counts a stocks share only once its save is confirmed", { skip: !url }, async () => {
  await withRepos(async (repos) => {
    const wallet = freshWallet();
    assert.equal(await repos.waitingForStocks(wallet), 0n);

    const first = await quoteSave(repos, wallet, plan(usd(1)));
    assert.equal(await repos.waitingForStocks(wallet), 0n, "an unconfirmed save is not proof of anything");

    await confirm(repos, wallet, first);
    assert.equal(await repos.waitingForStocks(wallet), usd(1));

    await confirm(repos, wallet, await quoteSave(repos, wallet, plan(usd(1))));
    assert.equal(await repos.waitingForStocks(wallet), usd(2));
  });
});

test("a quoted buy counts against what waits at once, and never takes it below zero", { skip: !url }, async () => {
  await withRepos(async (repos) => {
    const wallet = freshWallet();
    await confirm(repos, wallet, await quoteSave(repos, wallet, plan(usd(1))));
    await confirm(repos, wallet, await quoteSave(repos, wallet, plan(usd(1))));

    const catchUp = await quoteSave(repos, wallet, plan(usd(5), usd(7)));
    assert.equal(await repos.waitingForStocks(wallet), 0n, "2 owed, 7 quoted: floored at zero, never negative");

    await confirm(repos, wallet, catchUp, usd(7));
    assert.equal(await repos.waitingForStocks(wallet), 0n, "2 + 5 owed, 7 bought");
  });
});

test("a buy confirmed as not made stops counting, so its share waits again", { skip: !url }, async () => {
  await withRepos(async (repos) => {
    const wallet = freshWallet();
    const fellBack = await quoteSave(repos, wallet, plan(usd(5), usd(5)));
    assert.equal(await repos.waitingForStocks(wallet), 0n);

    await confirm(repos, wallet, fellBack, 0n);
    assert.equal(await repos.waitingForStocks(wallet), usd(5));
  });
});

test("one wallet's stocks never count for another", { skip: !url }, async () => {
  await withRepos(async (repos) => {
    const saver = freshWallet();
    await confirm(repos, saver, await quoteSave(repos, saver, plan(usd(4))));
    assert.equal(await repos.waitingForStocks(saver), usd(4));
    assert.equal(await repos.waitingForStocks(freshWallet()), 0n);
  });
});

test("a save that is all buy is confirmed by its buy alone, once, and counts what it bought", { skip: !url }, async () => {
  await withRepos(async (repos) => {
    const wallet = freshWallet();
    const sourceTx = await quoteSave(repos, wallet, plan(usd(5), usd(5)), usd(5));
    await claim(repos, wallet, sourceTx);
    const buyTx = freshTx();
    const report = { chainId: 8453, sourceTx, wallet, buyTx, usdMicros: usd(5), indexBought: usd(5) };

    assert.equal(await repos.confirmSave(report), true);
    assert.equal(await repos.confirmSave(report), true, "reporting it again is harmless");
    assert.equal(await repos.confirmSave({ ...report, buyTx: freshTx() }), false, "another buy cannot replace it");
    assert.equal((await repos.savedTotals(wallet)).usdMicros, usd(5));
    assert.equal(await repos.waitingForStocks(wallet), 0n);
  });
});

test("one buy confirms one save, and a transfer counted one way cannot be counted the other", { skip: !url }, async () => {
  await withRepos(async (repos) => {
    const wallet = freshWallet();
    const [first, second, third] = [
      await quoteSave(repos, wallet, plan(usd(5), usd(5))),
      await quoteSave(repos, wallet, plan(usd(5), usd(5))),
      await quoteSave(repos, wallet, plan(usd(5), usd(5))),
    ];
    for (const source of [first, second, third]) await claim(repos, wallet, source);
    const [saveTx, buyTx] = [freshTx(), freshTx()];
    const report = { chainId: 8453, wallet, usdMicros: usd(10), indexBought: usd(5) };

    assert.equal(await repos.confirmSave({ ...report, sourceTx: first, saveTx, buyTx }), true);
    assert.equal(await repos.confirmSave({ ...report, sourceTx: second, saveTx: freshTx(), buyTx }), false, "reused buy");
    assert.equal(await repos.confirmSave({ ...report, sourceTx: second, saveTx: buyTx, buyTx: freshTx() }), false, "a buy as a save");
    assert.equal(await repos.confirmSave({ ...report, sourceTx: third, saveTx: freshTx(), buyTx: saveTx }), false, "a save as a buy");
    assert.equal(await repos.confirmSave({ chainId: 8453, wallet, sourceTx: third, usdMicros: usd(10) }), false, "nothing reported");
    assert.equal((await repos.savedTotals(wallet)).usdMicros, usd(10));
  });
});

test("a smart account's one transaction can be both the buy and the save of the same claim", { skip: !url }, async () => {
  await withRepos(async (repos) => {
    const wallet = freshWallet();
    const sourceTx = await quoteSave(repos, wallet, plan(usd(5), usd(5)));
    await claim(repos, wallet, sourceTx);
    const batched = freshTx();
    const report = { chainId: 8453, sourceTx, wallet, saveTx: batched, buyTx: batched, usdMicros: usd(10), indexBought: usd(5) };
    assert.equal(await repos.confirmSave(report), true);
    assert.equal(await repos.confirmSave(report), true);
  });
});

test("a quoted buy that is never confirmed stops counting an hour after its deadline, so its share is offered again", { skip: !url }, async () => {
  await withRepos(async (repos) => {
    const forgotten = freshWallet();
    await confirm(repos, forgotten, await quoteSave(repos, forgotten, plan(usd(5))));
    await quoteSave(repos, forgotten, plan(usd(1), usd(6), nowSeconds() - 7_200n));
    assert.equal(await repos.waitingForStocks(forgotten), usd(5), "a buy two hours past its deadline is not in flight");

    const inFlight = freshWallet();
    await confirm(repos, inFlight, await quoteSave(repos, inFlight, plan(usd(5))));
    await quoteSave(repos, inFlight, plan(usd(1), usd(6)));
    assert.equal(await repos.waitingForStocks(inFlight), 0n, "a buy within its deadline may be in flight: never offered twice");

    const late = freshWallet();
    await confirm(repos, late, await quoteSave(repos, late, plan(usd(5))));
    await quoteSave(repos, late, plan(usd(1), usd(6), nowSeconds() - 1_800n));
    assert.equal(await repos.waitingForStocks(late), 0n, "within the hour after its deadline it still counts, while its confirm may come");
  });
});
