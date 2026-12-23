import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { encodeAbiParameters, encodeEventTopics, getAddress, parseAbiItem, type Address, type Hash } from "viem";
import type { BaseAdapter } from "@staq/chains";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import type { QuoteRow, Repos } from "./db/repos.ts";
import type { SaveReceipt } from "./engine/confirm.ts";
import type { StocksPlan } from "./engine/stocks.ts";
import type { ReserveService } from "./reserve/service.ts";

const raw = JSON.parse(readFileSync(new URL("./engine/index-buy.fixture.json", import.meta.url), "utf8"));
const WALLET = getAddress(raw.from);
const RESERVE = getAddress(raw.reserve);
const MAG7 = getAddress(raw.index);
const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const SPEND = BigInt(raw.spend);
const SAVE = 10_000_000n;
const BUY_BLOCK = BigInt(raw.blockNumber);

const hash = (digit: string) => `0x${digit.repeat(64)}` as Hash;
const SOURCE_TX = hash("a");
const SAVE_TX = hash("b");
const BUY_TX = hash("c");
const WHOLE_SAVE_TX = hash("d");
const REVERTED_BUY_TX = hash("e");

const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const usdcInto = (to: Address, value: bigint): SaveReceipt => ({
  status: "success",
  blockNumber: BUY_BLOCK + 1n,
  logs: [
    {
      address: USDC,
      topics: encodeEventTopics({ abi: [transfer], eventName: "Transfer", args: { from: WALLET, to } }) as Hash[],
      data: encodeAbiParameters([{ type: "uint256" }], [value]),
    },
  ],
});

const receipts = new Map<Hash, SaveReceipt>([
  [SOURCE_TX, { status: "success", blockNumber: BUY_BLOCK - 1n, logs: [] }],
  [SAVE_TX, usdcInto(RESERVE, SAVE - SPEND)],
  [BUY_TX, { status: raw.status, blockNumber: BUY_BLOCK, logs: raw.logs }],
  [WHOLE_SAVE_TX, usdcInto(RESERVE, SAVE)],
  [REVERTED_BUY_TX, { status: "reverted", blockNumber: BUY_BLOCK, logs: [] }],
]);

const stocksWithBuy: StocksPlan = {
  shareOfSave: SPEND,
  waitingBefore: 0n,
  waitingAfter: 0n,
  buy: {
    index: MAG7,
    indexSalt: "0x01a4ad621911ca1c49dadae9d77ec1fe5fd0eada3671ebad0aa27b75fdaf4e34",
    amountIn: SPEND,
    quotedOut: BigInt(raw.quotedOut),
    minAmountOut: BigInt(raw.minAmountOut),
    to: getAddress("0x6fF5693b99212Da76ad316178A184AB56D299b43"),
    data: "0x3593564c",
    value: 0n,
    gasLimit: 7_000_000n,
    deadline: 1_795_000_900n,
  },
};

function quoteRow(stocks?: StocksPlan): QuoteRow {
  return {
    ref: SOURCE_TX,
    wallet: WALLET,
    chainId: 8453,
    sourceTx: SOURCE_TX,
    ruleVersion: 1,
    txType: "buy",
    valueUsdMicros: SAVE * 10n,
    allocUsdMicros: SAVE,
    token: USDC,
    amount: SAVE - (stocks?.buy?.amountIn ?? 0n),
    priceSources: ["test"],
    decision: "allocate",
    ...(stocks === undefined ? {} : { stocks }),
  };
}

function appWith(quoted: QuoteRow, hubRecordedTheSave = false) {
  const recorded: Parameters<Repos["confirmSave"]>[0][] = [];
  const claimed: string[] = [];
  const repos = {
    claimSave: async (input: Parameters<Repos["claimSave"]>[0]) => {
      claimed.push(input.sourceTx);
      return "won";
    },
    findQuote: async () => quoted,
    findReserve: async () => ({ reserveAddress: RESERVE }),
    confirmSave: async (input: Parameters<Repos["confirmSave"]>[0]) => {
      recorded.push(input);
      return true;
    },
  } as unknown as Repos;
  const adapter = {
    chainId: 8453,
    ref: (txHash: Hash) => txHash,
    refUsed: async () => hubRecordedTheSave,
    client: {
      getTransactionReceipt: async ({ hash: wanted }: { hash: Hash }) => {
        const receipt = receipts.get(wanted);
        if (!receipt) throw new Error("unknown transaction");
        return receipt;
      },
    },
  } as unknown as BaseAdapter;
  const config = loadConfig({
    DATABASE_URL: "postgres://localhost/staq",
    BASE_RPC_PRIMARY: "https://example.invalid/a",
    BASE_RPC_FALLBACK: "https://example.invalid/b",
  } as NodeJS.ProcessEnv);
  const app = createApp({ config, adapter, repos, reserveService: {} as ReserveService });

  const confirm = async (body: Record<string, string>) => {
    const response = await app.request(`/v1/wallets/${WALLET}/saves/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceTxHash: SOURCE_TX, ...body }),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { confirm, recorded, claimed };
}

test("a save with a buy is confirmed by both transactions, and records what was bought", async () => {
  const { confirm, recorded } = appWith(quoteRow(stocksWithBuy));
  const response = await confirm({ saveTxHash: SAVE_TX, buyTxHash: BUY_TX });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { saved: true, usdMicros: SAVE.toString(), indexBought: SPEND.toString() });
  assert.deepEqual(recorded, [
    { chainId: 8453, sourceTx: SOURCE_TX, wallet: WALLET, saveTx: SAVE_TX, buyTx: BUY_TX, usdMicros: SAVE, indexBought: SPEND },
  ]);
});

test("a buy that fell back is confirmed by the whole save allocated, and records nothing bought", async () => {
  const { confirm, recorded } = appWith(quoteRow(stocksWithBuy));
  const response = await confirm({ saveTxHash: WHOLE_SAVE_TX });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { saved: true, usdMicros: SAVE.toString(), indexBought: "0" });
  assert.equal(recorded[0]?.indexBought, 0n);
  assert.equal(recorded[0]?.buyTx, undefined);
});

test("a reported buy the quote did not offer is refused, and nothing is recorded", async () => {
  const { confirm, recorded } = appWith(quoteRow());
  const response = await confirm({ saveTxHash: WHOLE_SAVE_TX, buyTxHash: BUY_TX });

  assert.equal(response.status, 409);
  assert.deepEqual(response.body, { error: "not_the_buy" });
  assert.deepEqual(recorded, []);
});

test("a save quoted without a buy confirms exactly as before", async () => {
  const { confirm } = appWith(quoteRow());
  const response = await confirm({ saveTxHash: WHOLE_SAVE_TX });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { saved: true, usdMicros: SAVE.toString() });
});

test("a report with neither a save nor a buy is not a request", async () => {
  const { confirm } = appWith(quoteRow(stocksWithBuy));
  assert.equal((await confirm({})).status, 400);
});

test("a buy that reverted, reported with the whole save, confirms the save and records no buy", async () => {
  const { confirm, recorded } = appWith(quoteRow(stocksWithBuy));
  const response = await confirm({ saveTxHash: WHOLE_SAVE_TX, buyTxHash: REVERTED_BUY_TX });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { saved: true, usdMicros: SAVE.toString(), indexBought: "0" });
  assert.equal(recorded[0]?.indexBought, 0n);
  assert.equal(recorded[0]?.buyTx, undefined);
});

test("a save the hub recorded is confirmed without a signed claim", async () => {
  const { confirm, claimed } = appWith(quoteRow(), true);
  const response = await confirm({ saveTxHash: WHOLE_SAVE_TX });
  assert.equal(response.status, 200);
  assert.deepEqual(claimed, [SOURCE_TX]);
});

test("a transfer the hub did not record still needs its claim", async () => {
  const { confirm, claimed } = appWith(quoteRow());
  await confirm({ saveTxHash: WHOLE_SAVE_TX });
  assert.deepEqual(claimed, []);
});

test("a transaction that is not the save opens no claim, whatever the hub says", async () => {
  const { confirm, claimed } = appWith(quoteRow(), true);
  assert.equal((await confirm({ saveTxHash: SAVE_TX })).status, 409);
  assert.deepEqual(claimed, []);
});
