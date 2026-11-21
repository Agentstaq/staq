import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Address, type Hash } from "viem";
import { TOKENS } from "@staq/chains";
import type { StocksPlan } from "../engine/stocks.ts";
import { createDb, migrate, type Db } from "./client.ts";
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
    await migrate(db);
    await run(new Repos(db), db);
  } finally {
    await db.end();
  }
}

function plan(shareOfSave: bigint, buy?: bigint): StocksPlan {
  return {
    shareOfSave,
    waitingBefore: 0n,
    waitingAfter: 0n,
    ...(buy === undefined
      ? { notBuying: { reason: "below_minimum" as const, minimumBuy: 2_760_078n } }
      : {
          buy: {
            index: INDEX,
            amountIn: buy,
            quotedOut: buy * 10n ** 11n,
            minAmountOut: buy * 99n * 10n ** 9n,
            to: getAddress("0x6fF5693b99212Da76ad316178A184AB56D299b43"),
            data: "0x3593564c",
            value: 0n,
            gasLimit: 7_000_000n,
            deadline: 1_795_000_900n,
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

async function confirm(repos: Repos, db: Db, wallet: Address, sourceTx: Hash, indexBought?: bigint) {
  assert.equal(await repos.claimSave({ chainId: 8453, sourceTx, wallet, claimant: randomHex(16) }), "won");
  assert.equal(await repos.confirmSave({ chainId: 8453, sourceTx, wallet, saveTx: freshTx(), usdMicros: usd(10) }), true);
  if (indexBought !== undefined) {
    await db`UPDATE save_claims SET index_bought = ${indexBought.toString()} WHERE source_tx = ${sourceTx.toLowerCase()}`;
  }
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
  await withRepos(async (repos, db) => {
    const wallet = freshWallet();
    assert.equal(await repos.waitingForStocks(wallet), 0n);

    const first = await quoteSave(repos, wallet, plan(usd(1)));
    assert.equal(await repos.waitingForStocks(wallet), 0n, "an unconfirmed save is not proof of anything");

    await confirm(repos, db, wallet, first);
    assert.equal(await repos.waitingForStocks(wallet), usd(1));

    await confirm(repos, db, wallet, await quoteSave(repos, wallet, plan(usd(1))));
    assert.equal(await repos.waitingForStocks(wallet), usd(2));
  });
});

test("a quoted buy counts against what waits at once, and never takes it below zero", { skip: !url }, async () => {
  await withRepos(async (repos, db) => {
    const wallet = freshWallet();
    await confirm(repos, db, wallet, await quoteSave(repos, wallet, plan(usd(1))));
    await confirm(repos, db, wallet, await quoteSave(repos, wallet, plan(usd(1))));

    const catchUp = await quoteSave(repos, wallet, plan(usd(5), usd(7)));
    assert.equal(await repos.waitingForStocks(wallet), 0n, "2 owed, 7 quoted: floored at zero, never negative");

    await confirm(repos, db, wallet, catchUp, usd(7));
    assert.equal(await repos.waitingForStocks(wallet), 0n, "2 + 5 owed, 7 bought");
  });
});

test("a buy confirmed as not made stops counting, so its share waits again", { skip: !url }, async () => {
  await withRepos(async (repos, db) => {
    const wallet = freshWallet();
    const fellBack = await quoteSave(repos, wallet, plan(usd(5), usd(5)));
    assert.equal(await repos.waitingForStocks(wallet), 0n);

    await confirm(repos, db, wallet, fellBack, 0n);
    assert.equal(await repos.waitingForStocks(wallet), usd(5));
  });
});

test("one wallet's stocks never count for another", { skip: !url }, async () => {
  await withRepos(async (repos, db) => {
    const saver = freshWallet();
    await confirm(repos, db, saver, await quoteSave(repos, saver, plan(usd(4))));
    assert.equal(await repos.waitingForStocks(saver), usd(4));
    assert.equal(await repos.waitingForStocks(freshWallet()), 0n);
  });
});
