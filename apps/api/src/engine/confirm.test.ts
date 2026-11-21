import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { encodeAbiParameters, encodeEventTopics, getAddress, parseAbiItem, type Address, type Hash } from "viem";
import {
  checkReportedSave,
  isIndexBuy,
  isSaveTransfer,
  type QuotedSave,
  type SaveReceipt,
} from "./confirm.ts";

const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

const raw = JSON.parse(readFileSync(new URL("./save-transfer.fixture.json", import.meta.url), "utf8"));
const real: SaveReceipt = {
  status: raw.status === "0x1" || raw.status === "success" ? "success" : "reverted",
  blockNumber: BigInt(raw.blockNumber),
  logs: raw.logs,
};

const WALLET = getAddress("0xee478415cc7a4576E6E03150223044127Eb4D6B2");
const RESERVE = getAddress("0xE03b26B45C42730D11a947784271085F351b6326");
const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const expected = { wallet: WALLET, reserve: RESERVE, token: USDC, amount: 500_000n, notBefore: 0n };

test("a real 0.5 USDC save into the reserve is recognised", () => {
  assert.equal(isSaveTransfer(real, expected), true);
});

test("the wrong amount, reserve, token or wallet is not that save", () => {
  assert.equal(isSaveTransfer(real, { ...expected, amount: 500_001n }), false);
  assert.equal(isSaveTransfer(real, { ...expected, reserve: getAddress("0x" + "1".repeat(40)) }), false);
  assert.equal(isSaveTransfer(real, { ...expected, token: getAddress("0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2") }), false);
  assert.equal(isSaveTransfer(real, { ...expected, wallet: getAddress("0x" + "2".repeat(40)) }), false);
});

test("a reverted transfer, or one mined before the trade, does not count", () => {
  assert.equal(isSaveTransfer({ ...real, status: "reverted" }, expected), false);
  assert.equal(isSaveTransfer(real, { ...expected, notBefore: real.blockNumber + 1n }), false);
});

const buyRaw = JSON.parse(readFileSync(new URL("./index-buy.fixture.json", import.meta.url), "utf8"));
const forkBuy: SaveReceipt = {
  status: buyRaw.status,
  blockNumber: BigInt(buyRaw.blockNumber),
  logs: buyRaw.logs,
};
const BUYER = getAddress(buyRaw.from);
const BUYER_RESERVE = getAddress(buyRaw.reserve);
const MAG7 = getAddress(buyRaw.index);
const SPEND = BigInt(buyRaw.spend);
const MIN_OUT = BigInt(buyRaw.minAmountOut);
const expectedBuy = {
  wallet: BUYER,
  reserve: BUYER_RESERVE,
  usdc: USDC,
  index: MAG7,
  amountIn: SPEND,
  minAmountOut: MIN_OUT,
  notBefore: 0n,
};

function usdcTransfer(from: Address, to: Address, value: bigint, blockNumber = forkBuy.blockNumber + 1n): SaveReceipt {
  return {
    status: "success",
    blockNumber,
    logs: [
      {
        address: USDC,
        topics: encodeEventTopics({ abi: [transfer], eventName: "Transfer", args: { from, to } }) as Hash[],
        data: encodeAbiParameters([{ type: "uint256" }], [value]),
      },
    ],
  };
}

test("a real $5 index buy into the reserve, run on a fork of Base, is recognised", () => {
  assert.equal(isIndexBuy(forkBuy, expectedBuy), true);
});

test("a buy that paid another amount, delivered elsewhere, or was paid by another wallet is not that buy", () => {
  assert.equal(isIndexBuy(forkBuy, { ...expectedBuy, amountIn: SPEND + 1n }), false);
  assert.equal(isIndexBuy(forkBuy, { ...expectedBuy, reserve: getAddress("0x" + "1".repeat(40)) }), false);
  assert.equal(isIndexBuy(forkBuy, { ...expectedBuy, index: getAddress("0xe979605b3844949F11a0031385D7CE2102682955") }), false);
  assert.equal(isIndexBuy(forkBuy, { ...expectedBuy, wallet: getAddress("0x" + "2".repeat(40)) }), false);
});

test("a buy that delivered less than the quote's minimum, reverted, or came before the trade does not count", () => {
  assert.equal(isIndexBuy(forkBuy, { ...expectedBuy, minAmountOut: 10n ** 19n }), false);
  assert.equal(isIndexBuy({ ...forkBuy, status: "reverted" }, expectedBuy), false);
  assert.equal(isIndexBuy(forkBuy, { ...expectedBuy, notBefore: forkBuy.blockNumber + 1n }), false);
});

const SAVE = 10_000_000n;
const quotedSplit: QuotedSave = {
  token: USDC,
  amount: SAVE - SPEND,
  allocUsdMicros: SAVE,
  buy: { index: MAG7, amountIn: SPEND, minAmountOut: MIN_OUT },
};
const reportedBy = { wallet: BUYER, reserve: BUYER_RESERVE, notBefore: 0n };

test("a save with a buy is confirmed by the buy and the allocate of the rest", () => {
  const check = checkReportedSave(quotedSplit, {
    ...reportedBy,
    buy: forkBuy,
    allocate: usdcTransfer(BUYER, BUYER_RESERVE, SAVE - SPEND),
  });
  assert.deepEqual(check, { confirmed: true, savedUsdMicros: SAVE, indexBought: SPEND });
});

test("a save that is all buy is confirmed by the buy alone, and a stray allocate is refused", () => {
  const allBuy: QuotedSave = { ...quotedSplit, amount: 0n, allocUsdMicros: SPEND };
  assert.deepEqual(checkReportedSave(allBuy, { ...reportedBy, buy: forkBuy }), {
    confirmed: true,
    savedUsdMicros: SPEND,
    indexBought: SPEND,
  });
  assert.deepEqual(
    checkReportedSave(allBuy, { ...reportedBy, buy: forkBuy, allocate: usdcTransfer(BUYER, BUYER_RESERVE, 1n) }),
    { confirmed: false, error: "unexpected_save" }
  );
});

test("when the buy fell back, the whole save allocated confirms it, and nothing was bought", () => {
  assert.deepEqual(checkReportedSave(quotedSplit, { ...reportedBy, allocate: usdcTransfer(BUYER, BUYER_RESERVE, SAVE) }), {
    confirmed: true,
    savedUsdMicros: SAVE,
    indexBought: 0n,
  });
});

test("an allocate of only the rest, with no buy, is not the save", () => {
  assert.deepEqual(
    checkReportedSave(quotedSplit, { ...reportedBy, allocate: usdcTransfer(BUYER, BUYER_RESERVE, SAVE - SPEND) }),
    { confirmed: false, error: "not_the_save" }
  );
});

test("a buy without the allocate of the rest is not yet a confirmed save", () => {
  assert.deepEqual(checkReportedSave(quotedSplit, { ...reportedBy, buy: forkBuy }), { confirmed: false, error: "save_missing" });
});

test("a buy that does not match the quote is refused, whatever else is reported", () => {
  const otherQuote: QuotedSave = { ...quotedSplit, buy: { ...quotedSplit.buy!, amountIn: SPEND - 1n }, amount: SAVE - SPEND + 1n };
  assert.deepEqual(
    checkReportedSave(otherQuote, { ...reportedBy, buy: forkBuy, allocate: usdcTransfer(BUYER, BUYER_RESERVE, SAVE - SPEND + 1n) }),
    { confirmed: false, error: "not_the_buy" }
  );
});

test("a save quoted without a buy is confirmed as before, and a reported buy is refused", () => {
  const plain: QuotedSave = { token: USDC, amount: SAVE, allocUsdMicros: SAVE };
  assert.deepEqual(checkReportedSave(plain, { ...reportedBy, allocate: usdcTransfer(BUYER, BUYER_RESERVE, SAVE) }), {
    confirmed: true,
    savedUsdMicros: SAVE,
  });
  assert.deepEqual(
    checkReportedSave(plain, { ...reportedBy, buy: forkBuy, allocate: usdcTransfer(BUYER, BUYER_RESERVE, SAVE) }),
    { confirmed: false, error: "not_the_buy" }
  );
  assert.deepEqual(checkReportedSave(plain, reportedBy), { confirmed: false, error: "save_missing" });
});

test("a smart account's single transaction that both buys and allocates the rest confirms the save", () => {
  const batched: SaveReceipt = { ...forkBuy, logs: [...forkBuy.logs, ...usdcTransfer(BUYER, BUYER_RESERVE, SAVE - SPEND).logs] };
  assert.deepEqual(checkReportedSave(quotedSplit, { ...reportedBy, buy: batched, allocate: batched }), {
    confirmed: true,
    savedUsdMicros: SAVE,
    indexBought: SPEND,
  });
});

test("a buy that reverted is no buy: the whole save allocated still confirms it", () => {
  const reverted: SaveReceipt = { ...forkBuy, status: "reverted", logs: [] };
  const wholeSave = usdcTransfer(BUYER, BUYER_RESERVE, SAVE);
  assert.deepEqual(checkReportedSave(quotedSplit, { ...reportedBy, buy: reverted, allocate: wholeSave }), {
    confirmed: true,
    savedUsdMicros: SAVE,
    indexBought: 0n,
  });
  const plain: QuotedSave = { token: USDC, amount: SAVE, allocUsdMicros: SAVE };
  assert.deepEqual(checkReportedSave(plain, { ...reportedBy, buy: reverted, allocate: wholeSave }), {
    confirmed: true,
    savedUsdMicros: SAVE,
  });
});
