import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Address } from "viem";
import { ALL_MORPHO, type Rule } from "@staq/core";
import { createDb, type Db } from "./client.ts";
import { migrateOnce } from "./migrateOnce.ts";
import { Repos } from "./repos.ts";

const url = process.env.STAQ_TEST_DATABASE_URL;

function freshWallet(): Address {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return getAddress(`0x${Buffer.from(bytes).toString("hex")}`);
}

async function withRepos(run: (repos: Repos, db: Db) => Promise<void>) {
  const db = createDb(url!);
  try {
    await migrateOnce(db);
    await run(new Repos(db), db);
  } finally {
    await db.end();
  }
}

async function signRule(repos: Repos, wallet: Address, rule: Rule) {
  const nonce = await repos.issueNonce(wallet);
  return repos.insertRuleVersion({ wallet, rule, nonce, message: "signed", signature: "0x01" });
}

const halfStocks: Rule = {
  mode: "percent",
  enabled: true,
  rateBps: 1_000n,
  types: ["buy", "sell", "send"],
  split: { morphoBps: 5_000n, stocksBps: 5_000n },
};

test("a rule's split is stored and read back", { skip: !url }, async () => {
  await withRepos(async (repos) => {
    const wallet = freshWallet();
    assert.deepEqual(await signRule(repos, wallet, halfStocks), { version: 1 });

    const stored = await repos.latestRule(wallet);
    assert.deepEqual(stored?.split, { morphoBps: 5_000n, stocksBps: 5_000n });
  });
});

test("a later rule replaces the split, and a rule naming none goes back to all Morpho", { skip: !url }, async () => {
  await withRepos(async (repos) => {
    const wallet = freshWallet();
    await signRule(repos, wallet, halfStocks);
    const { split: _dropped, ...noSplit } = halfStocks;
    assert.deepEqual(await signRule(repos, wallet, noSplit), { version: 2 });

    assert.deepEqual((await repos.latestRule(wallet))?.split, ALL_MORPHO);
  });
});

test("a rule stored before splits existed reads as all Morpho", { skip: !url }, async () => {
  await withRepos(async (repos, db) => {
    const wallet = freshWallet();
    await db`
      INSERT INTO rules (wallet, version, enabled, mode, rate_bps, types, message, signature)
      VALUES (${wallet.toLowerCase()}, 1, true, 'percent', 1000, ${["buy"]}, 'STAQ rule update v1', '0x01')
    `;

    assert.deepEqual((await repos.latestRule(wallet))?.split, ALL_MORPHO);
  });
});

test("the database refuses a stocks share above 100%", { skip: !url }, async () => {
  await withRepos(async (_repos, db) => {
    const wallet = freshWallet();
    await assert.rejects(
      db`
        INSERT INTO rules (wallet, version, enabled, mode, rate_bps, types, stocks_bps, message, signature)
        VALUES (${wallet.toLowerCase()}, 1, true, 'percent', 1000, ${["buy"]}, 10001, 'signed', '0x01')
      `,
      /check constraint/
    );
  });
});
