import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  encodeAbiParameters,
  encodeEventTopics,
  parseAbiItem,
  type Address,
  type Hash,
  type TransactionReceipt,
} from "viem";
import { isSkip, type Skip } from "@staq/core";
import { classify, verifySourceTx, type VerifiedTx } from "./verify.ts";
import { STAQ_FEE_SAFE, TOKENS, UNISWAP_V4 } from "./addresses.ts";

const WALLET: Address = "0x2222222222222222222222222222222222222222";
const RESERVE: Address = "0x1111111111111111111111111111111111111111";
const STRANGER: Address = "0x3333333333333333333333333333333333333333";
const INDEX: Address = "0x5555555555555555555555555555555555555555";
const POOL_MANAGER: Address = "0x498581fF718922c3f8e6A244956aF099B2652b2b";
const ROUTER: Address = "0x6fF5693b99212Da76ad316178A184AB56D299b43";
const USDC = TOKENS.USDC.address as Address;
const WETH = TOKENS.WETH.address as Address;
const TX: Hash = `0x${"ab".repeat(32)}`;

const transferEvent = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)"
);

function transferLog(token: Address, from: Address, to: Address, value: bigint) {
  return {
    address: token,
    topics: encodeEventTopics({ abi: [transferEvent], eventName: "Transfer", args: { from, to } }),
    data: encodeAbiParameters([{ type: "uint256" }], [value]),
  };
}

function receipt(logs: ReturnType<typeof transferLog>[], to: Address = USDC): TransactionReceipt {
  return {
    status: "success",
    blockNumber: 1n,
    transactionHash: TX,
    to,
    logs,
  } as unknown as TransactionReceipt;
}

/** A client stub: just enough for the paths under test. */
function client(receiptValue: TransactionReceipt, chainId = 8453) {
  return {
    waitForTransactionReceipt: async () => receiptValue,
    getChainId: async () => chainId,
    getTransaction: async () => ({ from: WALLET }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

test("an ordinary transfer to a stranger is a verifiable trade", async () => {
  const result = await verifySourceTx(
    client(receipt([transferLog(USDC, WALLET, STRANGER, 200_000_000n)])),
    WALLET,
    TX,
    8453,
    { staqAddresses: [] }
  );

  assert.equal(isSkip(result), false);
  const tx = result as VerifiedTx;
  assert.equal(tx.deltas.length, 1);
  assert.equal(tx.deltas[0]!.delta, -200_000_000n);
});

test("a transfer into the reserve is recognised as STAQ's own move", async () => {
  // The regression this file exists for: the reserve is an *argument* of
  // `transfer`, so it never appears as `receipt.to` or as a log address. A
  // guard that only inspects called contracts misses it entirely, and then
  // every save looks like a send and triggers another save.
  const result = await verifySourceTx(
    client(receipt([transferLog(USDC, WALLET, RESERVE, 20_000_000n)])),
    WALLET,
    TX,
    8453,
    { staqAddresses: [RESERVE] }
  );

  assert.equal(isSkip(result), true);
  assert.equal((result as Skip).reason, "staq_tx");
});

test("a stranger's transfer to the reserve in the same tx does not implicate us", async () => {
  // Only the wallet's own counterparties count. Someone else paying the reserve
  // is not this wallet making a save.
  const result = await verifySourceTx(
    client(
      receipt([
        transferLog(USDC, WALLET, STRANGER, 200_000_000n),
        transferLog(USDC, STRANGER, RESERVE, 1n),
      ])
    ),
    WALLET,
    TX,
    8453,
    { staqAddresses: [RESERVE], indexTokens: [INDEX] }
  );

  assert.equal(isSkip(result), false);
});

function indexBuy(recipient: Address) {
  return receipt(
    [
      transferLog(USDC, WALLET, POOL_MANAGER, 5_000_000n),
      transferLog(INDEX, POOL_MANAGER, recipient, 4_970_000_000_000_000_000n),
    ],
    ROUTER
  );
}

test("an index buy paid into the reserve is recognised as STAQ's own move", async () => {
  const result = await verifySourceTx(client(indexBuy(RESERVE)), WALLET, TX, 8453, {
    staqAddresses: [RESERVE],
    indexTokens: [INDEX],
  });

  assert.equal(isSkip(result), true);
  assert.equal((result as Skip).reason, "staq_tx");
});

test("a swap that saved a slice of its own proceeds never triggers a second save", async () => {
  const sale = receipt(
    [
      transferLog(USDC, POOL_MANAGER, ROUTER, 100_000_000n),
      transferLog(USDC, ROUTER, RESERVE, 10_000_000n),
      transferLog(USDC, ROUTER, WALLET, 90_000_000n),
    ],
    ROUTER
  );
  const result = await verifySourceTx(client(sale), WALLET, TX, 8453, { staqAddresses: [RESERVE] });
  assert.equal((result as Skip).reason, "staq_tx");
});

test("buying the index into the wallet itself is still the user's own trade", async () => {
  const result = await verifySourceTx(client(indexBuy(WALLET)), WALLET, TX, 8453, {
    staqAddresses: [RESERVE],
    indexTokens: [INDEX],
  });

  assert.equal(isSkip(result), false);
  assert.equal(classify(result as VerifiedTx, [USDC]), "buy");
});

test("a failed transaction never allocates", async () => {
  const failed = { ...receipt([]), status: "reverted" } as unknown as TransactionReceipt;
  const result = await verifySourceTx(client(failed), WALLET, TX, 8453, { staqAddresses: [] });
  assert.equal((result as Skip).reason, "tx_failed");
});

test("a transaction from a different wallet is refused", async () => {
  const result = await verifySourceTx(
    client(receipt([transferLog(USDC, STRANGER, WALLET, 5n)])),
    STRANGER, // we claim to be the stranger, but tx.from is WALLET
    TX,
    8453,
    { staqAddresses: [] }
  );
  assert.equal((result as Skip).reason, "not_wallet_tx");
});

test("the wrong chain is refused", async () => {
  const result = await verifySourceTx(
    client(receipt([transferLog(USDC, WALLET, STRANGER, 5n)]), 1),
    WALLET,
    TX,
    8453,
    { staqAddresses: [] }
  );
  assert.equal((result as Skip).reason, "unsupported_chain");
});

test("multi-hop transfers through a router net out, instead of double counting", async () => {
  // A swap router often moves a token through several hops. Counting each
  // Transfer separately would value a $200 trade at a multiple of $200.
  const result = await verifySourceTx(
    client(
      receipt([
        transferLog(USDC, WALLET, STRANGER, 200_000_000n),
        transferLog(USDC, STRANGER, WALLET, 50_000_000n),
        transferLog(WETH, STRANGER, WALLET, 10n ** 17n),
      ])
    ),
    WALLET,
    TX,
    8453,
    { staqAddresses: [] }
  );

  const tx = result as VerifiedTx;
  const usdc = tx.deltas.find((delta) => delta.token.toLowerCase() === USDC.toLowerCase());
  assert.equal(usdc?.delta, -150_000_000n, "net, not gross");
});

test("classification comes from the chain, and intent only breaks the buy/sell tie", () => {
  const send: VerifiedTx = {
    txHash: TX,
    chainId: 8453,
    wallet: WALLET,
    blockNumber: 1n,
    deltas: [{ token: USDC, delta: -200_000_000n }],
    touched: [],
  };

  // Outflow with no inflow is a send whatever the agent claims.
  assert.equal(classify(send, [USDC], "buy"), "send");

  const swap: VerifiedTx = {
    ...send,
    deltas: [
      { token: WETH, delta: -(10n ** 17n) },
      { token: USDC, delta: 200_000_000n },
    ],
  };

  // Into a stablecoin with no stated intent reads as a sell.
  assert.equal(classify(swap, [USDC]), "sell");
  // A stated intent settles buy vs sell, which is genuinely what the user said.
  assert.equal(classify(swap, [USDC], "buy"), "buy");
});

// --- valuation across legs (spec sections 5 and 8) -------------------------

import { BaseAdapter } from "./index.ts";

const MEMECOIN: Address = "0x9999999999999999999999999999999999999999";

/** Prices USDC at par and knows nothing about anything else. */
const oracle = {
  async usdValueOf(token: Address, amount: bigint) {
    if (token.toLowerCase() === USDC.toLowerCase()) return amount;
    return skipUnpriceable;
  },
  async amountFor() {
    return skipUnpriceable;
  },
  sources: () => ["test"],
};

const skipUnpriceable = { kind: "skip", reason: "unpriceable" } as const;

const adapter = new BaseAdapter({ rpcUrls: ["http://127.0.0.1:1"], staqAddresses: [] });

function tx(deltas: { token: Address; delta: bigint }[]): VerifiedTx {
  return { txHash: TX, chainId: 8453, wallet: WALLET, blockNumber: 1n, deltas, touched: [] };
}

test("buying an unsupported token is valued on what was spent", async () => {
  const value = await adapter.valueTrade(
    tx([
      { token: USDC, delta: -200_000_000n },
      { token: MEMECOIN, delta: 5_000n },
    ]),
    oracle
  );
  assert.equal(value, 200_000_000n);
});

test("selling an unsupported token is valued on what was received", async () => {
  // Spec section 8: the traded asset need not be supported. Valuing only the
  // outflow would skip this trade entirely and save the user nothing.
  const value = await adapter.valueTrade(
    tx([
      { token: MEMECOIN, delta: -5_000n },
      { token: USDC, delta: 200_000_000n },
    ]),
    oracle
  );
  assert.equal(value, 200_000_000n);
});

test("an unpriceable outflow is not partially summed", async () => {
  // Summing only the priceable part would understate the trade and save less
  // than the user's rule says.
  const value = await adapter.valueTrade(
    tx([
      { token: USDC, delta: -50_000_000n },
      { token: MEMECOIN, delta: -5_000n },
      { token: USDC, delta: 0n },
    ]),
    oracle
  );
  assert.equal(isSkip(value), true);
});

test("sending an unsupported token with nothing received is unpriceable", async () => {
  const value = await adapter.valueTrade(tx([{ token: MEMECOIN, delta: -5_000n }]), oracle);
  assert.equal(isSkip(value), true);
  assert.equal((value as Skip).reason, "unpriceable");
});

test("a real buy of native ETH with USDC is a buy, not a send", async () => {
  // Mainnet, 2026-10-05. Before this was handled the router's ETH payout was
  // invisible, the trade read as USDC leaving with nothing back, and it was
  // classified as a send, which a buy-and-sell rule would never save on.
  const { readFile } = await import("node:fs/promises");
  const fixture = JSON.parse(
    await readFile(new URL("./fixtures/buy-eth-with-usdc.json", import.meta.url), "utf8")
  ) as { logs: ReturnType<typeof transferLog>[] };
  const buyer: Address = "0xee478415cc7a4576E6E03150223044127Eb4D6B2";

  const verified = await verifySourceTx(
    client(receipt(fixture.logs, "0x0000000071727De22E5E9d8BAf0edAc6f37da032")),
    buyer,
    TX,
    8453,
    { staqAddresses: [] }
  );
  assert.equal(isSkip(verified), false, isSkip(verified) ? verified.reason : "");
  const tx = verified as VerifiedTx;

  const usdc = tx.deltas.find((delta) => delta.token.toLowerCase() === USDC.toLowerCase());
  const eth = tx.deltas.find((delta) => delta.token.toLowerCase() === (TOKENS.ETH.address as string).toLowerCase());
  assert.equal(usdc?.delta, -999_198n);
  assert.equal(eth?.delta, 367_100_942_043_178n);
  assert.equal(classify(tx, [USDC, TOKENS.USDT.address as Address]), "buy");
});

const withdrawalEvent = parseAbiItem("event Withdrawal(address indexed src, uint256 wad)");
const depositEvent = parseAbiItem("event Deposit(address indexed dst, uint256 wad)");

function wethLog(event: "Withdrawal" | "Deposit", who: Address, wad: bigint) {
  const abi = event === "Withdrawal" ? [withdrawalEvent] : [depositEvent];
  const args = event === "Withdrawal" ? { src: who } : { dst: who };
  return {
    address: WETH,
    topics: encodeEventTopics({ abi, eventName: event, args } as never),
    data: encodeAbiParameters([{ type: "uint256" }], [wad]),
  };
}

test("selling native ETH for USDC is a sell, valued on the ETH that was wrapped", async () => {
  const router: Address = "0x4444444444444444444444444444444444444444";
  const verified = await verifySourceTx(
    client(
      receipt([
        wethLog("Deposit", router, 1_000_000_000_000_000n), // 0.001 ETH wrapped by the router
        transferLog(USDC, router, WALLET, 3_000_000n),
      ])
    ),
    WALLET,
    TX,
    8453,
    { staqAddresses: [] }
  );
  const tx = verified as VerifiedTx;
  const eth = tx.deltas.find((delta) => delta.token.toLowerCase() === (TOKENS.ETH.address as string).toLowerCase());
  assert.equal(eth?.delta, -1_000_000_000_000_000n);
  assert.equal(classify(tx, [USDC]), "sell");
});

test("a send with an unrelated unwrap is still a send when tokens moved both ways", async () => {
  // Both legs are already visible, so WETH events are not read into it.
  const verified = await verifySourceTx(
    client(
      receipt([
        transferLog(USDC, WALLET, STRANGER, 5_000_000n),
        transferLog(WETH, STRANGER, WALLET, 1_000n),
        wethLog("Withdrawal", STRANGER, 9_999n),
      ])
    ),
    WALLET,
    TX,
    8453,
    { staqAddresses: [] }
  );
  const tx = verified as VerifiedTx;
  assert.equal(tx.deltas.length, 2);
});

test("a plain USDC send with no WETH involvement stays a send", async () => {
  const verified = await verifySourceTx(
    client(receipt([transferLog(USDC, WALLET, STRANGER, 1_000_000n)])),
    WALLET,
    TX,
    8453,
    { staqAddresses: [] }
  );
  assert.equal(classify(verified as VerifiedTx, [USDC]), "send");
});

test("the adapter hands its index tokens to the guard, alongside the caller's reserve", async () => {
  const withIndex = new BaseAdapter({
    rpcUrls: ["http://127.0.0.1:1"],
    staqAddresses: [],
    indexTokens: [INDEX],
  });
  Object.assign(withIndex.client, client(indexBuy(RESERVE)));

  const result = await withIndex.verifySourceTx(WALLET, TX, [RESERVE]);

  assert.equal(isSkip(result), true);
  assert.equal((result as Skip).reason, "staq_tx");
});

const redeemFixture = JSON.parse(readFileSync(new URL("./index-redeem.fixture.json", import.meta.url), "utf8"));
const REDEEM_WALLET = redeemFixture.wallet as Address;
const MAG7 = redeemFixture.index as Address;

function forkRedeemClient() {
  const redeemed = {
    status: "success",
    blockNumber: BigInt(redeemFixture.blockNumber),
    transactionHash: TX,
    to: MAG7,
    logs: redeemFixture.logs.map((log: Record<string, unknown>) => ({ ...log, blockNumber: BigInt(log.blockNumber as string) })),
  } as unknown as TransactionReceipt;
  return {
    waitForTransactionReceipt: async () => redeemed,
    getChainId: async () => 8453,
    getTransaction: async () => ({ from: REDEEM_WALLET }),
  } as unknown as Parameters<typeof verifySourceTx>[0];
}

test("turning STAQ's index into its stocks is STAQ's own move, never a trade to save on", async () => {
  const result = await verifySourceTx(forkRedeemClient(), REDEEM_WALLET, TX, 8453, {
    staqAddresses: [RESERVE],
    indexTokens: [MAG7],
  });
  assert.equal(isSkip(result), true);
  assert.equal((result as Skip).reason, "staq_tx");
});

test("with no index configured, a redeem is judged like any other transaction", async () => {
  const result = await verifySourceTx(forkRedeemClient(), REDEEM_WALLET, TX, 8453, { staqAddresses: [RESERVE] });
  assert.equal(isSkip(result), false);
});

const GAS_COST = 1_000n;
const ENTRY_POINT_V7: Address = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
const ENTRY_POINT_V8: Address = "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108";
const PAYMASTER: Address = "0x4444444444444444444444444444444444444444";
const NO_PAYMASTER: Address = "0x0000000000000000000000000000000000000000";
const PLAIN_TOKEN: Address = "0x6666666666666666666666666666666666666666";
const userOperationEvent = parseAbiItem(
  "event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)"
);

function operationLog(sender: Address, options: { entryPoint?: Address; success?: boolean; paymaster?: Address } = {}) {
  return {
    address: options.entryPoint ?? ENTRY_POINT_V7,
    topics: encodeEventTopics({
      abi: [userOperationEvent],
      eventName: "UserOperationEvent",
      args: { userOpHash: TX, sender, paymaster: options.paymaster ?? PAYMASTER },
    }),
    data: encodeAbiParameters(
      [{ type: "uint256" }, { type: "bool" }, { type: "uint256" }, { type: "uint256" }],
      [1n, options.success ?? true, GAS_COST, 1n]
    ),
  };
}

function bundledClient(logs: ReturnType<typeof transferLog>[], ethChange: bigint | "unreadable" = 0n, depositChange = 0n) {
  return {
    ...client(receipt(logs, ENTRY_POINT_V7)),
    getTransaction: async () => ({ from: STRANGER, value: 0n }),
    getBalance: async ({ blockNumber }: { blockNumber: bigint }) => {
      if (ethChange === "unreadable") throw new Error("state pruned");
      return blockNumber === 1n ? 10n ** 18n + ethChange : 10n ** 18n;
    },
    readContract: async ({ functionName, args, blockNumber }: { functionName: string; args: unknown[]; blockNumber: bigint }) => {
      assert.deepEqual([functionName, args], ["balanceOf", [WALLET]]);
      return blockNumber === 1n ? 10n ** 15n + depositChange : 10n ** 15n;
    },
  } as never;
}

const verifyBundled = (logs: ReturnType<typeof transferLog>[], ethChange?: bigint | "unreadable", depositChange?: bigint) =>
  verifySourceTx(bundledClient(logs, ethChange, depositChange), WALLET, TX, 8453, { staqAddresses: [RESERVE] });

const typeOf = (tx: VerifiedTx | Skip) => (isSkip(tx) ? tx : classify(tx, [USDC]));

test("the wallet's own operation is found wherever it sits in a bundle, and only its logs count", async () => {
  const bundle = [
    transferLog(USDC, STRANGER, RESERVE, 9n),
    operationLog(STRANGER),
    transferLog(USDC, WALLET, ROUTER, 5_000_000n),
    transferLog(PLAIN_TOKEN, ROUTER, WALLET, 7n),
    operationLog(WALLET),
    transferLog(USDC, ROUTER, WALLET, 1_000_000n),
    operationLog(STRANGER),
  ];
  const tx = (await verifyBundled(bundle)) as VerifiedTx;
  assert.equal(tx.deltas.find((delta) => delta.token === USDC.toLowerCase())?.delta, -5_000_000n);
  assert.equal(typeOf(tx), "buy");
});

test("a bundle without the wallet's operation, or with a reverted one, is refused", async () => {
  const trade = transferLog(USDC, WALLET, ROUTER, 5n);
  assert.equal(((await verifyBundled([trade, operationLog(STRANGER)])) as Skip).reason, "not_wallet_tx");
  const reverted = [trade, operationLog(WALLET, { success: false }), operationLog(STRANGER)];
  assert.equal(((await verifyBundled(reverted)) as Skip).reason, "tx_failed");
});

test("an operation through the v0.8 EntryPoint belongs to the wallet that sent it", async () => {
  const logs = [transferLog(USDC, WALLET, STRANGER, 5n), operationLog(WALLET, { entryPoint: ENTRY_POINT_V8 })];
  assert.equal(typeOf(await verifyBundled(logs)), "send");
});

test("trades whose ETH leg never touched WETH are typed by the wallet's ETH balance", async () => {
  const usdcOut = [transferLog(USDC, WALLET, POOL_MANAGER, 5n), operationLog(WALLET)];
  assert.equal(typeOf(await verifyBundled(usdcOut, 100n)), "buy");
  assert.equal(typeOf(await verifyBundled(usdcOut, 0n)), "send");

  const tokenIn = [transferLog(PLAIN_TOKEN, POOL_MANAGER, WALLET, 5n), operationLog(WALLET)];
  const bought = (await verifyBundled(tokenIn, -100n)) as VerifiedTx;
  assert.equal(typeOf(bought), "buy");
  assert.equal(bought.deltas.at(-1)?.delta, -100n);
});

test("sending ETH is a send of what left, without the gas the wallet paid", async () => {
  const selfPaid = [operationLog(WALLET, { paymaster: NO_PAYMASTER })];
  const tx = (await verifyBundled(selfPaid, -500n - GAS_COST)) as VerifiedTx;
  assert.equal(typeOf(tx), "send");
  assert.equal(tx.deltas[0]?.delta, -500n);
});

test("receiving a token while only paying gas is not a trade", async () => {
  const claimed = [transferLog(PLAIN_TOKEN, STRANGER, WALLET, 5n), operationLog(WALLET, { paymaster: NO_PAYMASTER })];
  assert.equal(((await typeOf(await verifyBundled(claimed, -GAS_COST))) as Skip).reason, "ineligible_type");
});

test("an ETH leg that cannot be read is retried later, not written off", async () => {
  const tokenIn = [transferLog(PLAIN_TOKEN, POOL_MANAGER, WALLET, 5n), operationLog(WALLET)];
  assert.equal(((await verifyBundled(tokenIn, "unreadable")) as Skip).reason, "unpriceable");
});

test("an ordinary wallet's ETH send is known from the transaction even without its balance", async () => {
  const plain = {
    ...(bundledClient([], "unreadable") as object),
    getTransaction: async () => ({ from: WALLET, value: 42n }),
  } as never;
  const tx = await verifySourceTx(plain, WALLET, TX, 8453, { staqAddresses: [RESERVE] });
  assert.equal((tx as VerifiedTx).deltas[0]?.delta, -42n);
});

test("wrapping the wallet's own ETH is not a send", async () => {
  const deposit = {
    address: WETH,
    topics: encodeEventTopics({
      abi: [parseAbiItem("event Deposit(address indexed dst, uint256 wad)")],
      args: { dst: WALLET },
    }),
    data: encodeAbiParameters([{ type: "uint256" }], [100n]),
  };
  const tx = await verifyBundled([deposit, operationLog(WALLET)] as ReturnType<typeof transferLog>[], -100n);
  assert.equal((typeOf(tx) as Skip).reason, "ineligible_type");
});

test("gas paid from, or left over in, the wallet's EntryPoint deposit is never a leg of a trade", async () => {
  const selfPaid = operationLog(WALLET, { paymaster: NO_PAYMASTER });
  const sent = [transferLog(USDC, WALLET, STRANGER, 5n), selfPaid];
  const received = [transferLog(USDC, STRANGER, WALLET, 5n), selfPaid];
  const leftover = 777n;
  for (const [ethChange, depositChange] of [
    [0n, -GAS_COST],
    [-GAS_COST - leftover, leftover],
    [-GAS_COST, 0n],
  ] as const) {
    assert.equal(typeOf(await verifyBundled(sent, ethChange, depositChange)), "send");
    assert.equal((typeOf(await verifyBundled(received, ethChange, depositChange)) as Skip).reason, "ineligible_type");
  }
  assert.equal(typeOf(await verifyBundled(sent, 900n - GAS_COST - leftover, leftover)), "buy");
});

test("a STAQ swap is never saved from again, whether it paid the fee or only reported to STAQ", async () => {
  const reasonFor = async (logs: ReturnType<typeof transferLog>[]) => {
    const tx = await verifySourceTx(client(receipt(logs, ROUTER)), WALLET, TX, 8453, { staqAddresses: [RESERVE] });
    return isSkip(tx) ? tx.reason : typeOf(tx);
  };
  const buy = [transferLog(USDC, WALLET, POOL_MANAGER, 100n), transferLog(PLAIN_TOKEN, POOL_MANAGER, WALLET, 7n)];
  const sell = [transferLog(PLAIN_TOKEN, WALLET, POOL_MANAGER, 7n), transferLog(USDC, UNISWAP_V4.universalRouter, WALLET, 100n)];
  assert.equal(await reasonFor(buy), "buy");
  for (const fee of [1n, 0n]) {
    assert.equal(await reasonFor([transferLog(USDC, WALLET, STAQ_FEE_SAFE, fee), ...buy]), "staq_tx");
    assert.equal(await reasonFor([...sell, transferLog(USDC, UNISWAP_V4.universalRouter, STAQ_FEE_SAFE, fee)]), "staq_tx");
  }
  assert.equal(await reasonFor([transferLog(USDC, STRANGER, STAQ_FEE_SAFE, 1n), ...buy]), "buy");
});
