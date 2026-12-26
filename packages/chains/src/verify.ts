import {
  decodeEventLog,
  isAddressEqual,
  parseAbi,
  parseAbiItem,
  zeroAddress,
  type Address,
  type Hash,
  type TransactionReceipt,
} from "viem";
import { isSkip, skip, type Skip, type TxType } from "@staq/core";
import { ENTRY_POINTS, isNativeToken, NATIVE_TOKEN, STAQ_FEE_SAFE, TOKENS, UNISWAP_V4 } from "./addresses.ts";
import type { BaseClient } from "./client.ts";

const transferEvent = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)"
);

const wethWithdrawal = parseAbiItem("event Withdrawal(address indexed src, uint256 wad)");
const wethDeposit = parseAbiItem("event Deposit(address indexed dst, uint256 wad)");

const userOperationEvent = parseAbiItem(
  "event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)"
);

const beforeExecutionEvent = parseAbiItem("event BeforeExecution()");
const entryPointAbi = parseAbi(["function balanceOf(address account) view returns (uint256)"]);

export interface TokenDelta {
  readonly token: Address;
  /** Positive if the wallet received, negative if it sent. */
  readonly delta: bigint;
}

export interface VerifiedTx {
  readonly txHash: Hash;
  readonly chainId: number;
  readonly wallet: Address;
  readonly blockNumber: bigint;
  /** Per-token net movement for this wallet, gas excluded. */
  readonly deltas: readonly TokenDelta[];
  /** Every address this transaction interacted with, for the recursion guard. */
  readonly touched: readonly Address[];
}

export interface VerifyOptions {
  /**
   * Addresses STAQ itself controls: the hub, and the caller's own reserve.
   *
   * The reserve has to be passed in per call rather than configured once,
   * because every user has a different one. Leaving it out makes a save look
   * like an ordinary send, and then saving triggers another save.
   */
  readonly staqAddresses: readonly Address[];
  readonly indexTokens?: readonly Address[];
  /** How long to wait for a pending transaction before skipping. */
  readonly receiptTimeoutMs?: number;
}

/**
 * Verify a source transaction from its receipt, and only from its receipt.
 *
 * Nothing here trusts the agent's account of what happened: not the amount, not
 * the direction, not even that the transaction succeeded. An LLM that has been
 * prompt-injected, or is simply confused, reports whatever it reports; the
 * chain is the only witness that cannot be talked into lying.
 */
export async function verifySourceTx(
  client: BaseClient,
  wallet: Address,
  txHash: Hash,
  expectedChainId: number,
  options: VerifyOptions
): Promise<VerifiedTx | Skip> {
  let receipt: TransactionReceipt;
  try {
    receipt = await client.waitForTransactionReceipt({
      hash: txHash,
      timeout: options.receiptTimeoutMs ?? 30_000,
      confirmations: 1,
    });
  } catch {
    return skip("tx_pending", "no receipt within the wait window");
  }

  if (receipt.status !== "success") return skip("tx_failed");

  const chainId = await client.getChainId();
  if (chainId !== expectedChainId) return skip("unsupported_chain");

  const action = await resolveAction(client, receipt, wallet);
  if (isSkip(action)) return action;
  receipt = { ...receipt, logs: action.logs };

  const touched = collectTouchedAddresses(receipt, wallet);
  const isStaqTx =
    touched.some((address) => options.staqAddresses.some((staq) => isAddressEqual(address, staq))) ||
    deliversToStaq(receipt, options.staqAddresses, options.indexTokens ?? []) ||
    paysOutIndex(receipt, wallet, options.indexTokens ?? []) ||
    reportsToStaq(receipt, wallet);
  // The recursion guard: STAQ's own saves and claims must never themselves be
  // treated as qualifying trades, or a save triggers a save.
  if (isStaqTx) return skip("staq_tx");

  const tokenDeltas = netTokenDeltas(receipt, wallet);
  const native = await otherNativeLeg(client, receipt, wallet, action, tokenDeltas);
  if (isSkip(native)) return native;
  const deltas = native === undefined ? tokenDeltas : [...tokenDeltas, native];

  return {
    txHash,
    chainId,
    wallet,
    blockNumber: receipt.blockNumber,
    deltas,
    touched,
  };
}

interface WalletAction {
  readonly logs: TransactionReceipt["logs"];
  readonly gasPaidByWallet: bigint;
  readonly gasDeposits: readonly Address[];
  readonly valueSent: bigint;
}

async function resolveAction(
  client: BaseClient,
  receipt: TransactionReceipt,
  wallet: Address
): Promise<WalletAction | Skip> {
  const operations = userOperations(receipt);

  if (operations.length === 0) {
    const transaction = await client.getTransaction({ hash: receipt.transactionHash });
    if (!isAddressEqual(transaction.from, wallet)) return skip("not_wallet_tx");
    return { logs: receipt.logs, gasPaidByWallet: transactionFee(receipt), gasDeposits: [], valueSent: transaction.value ?? 0n };
  }

  const own = operations.filter((operation) => isAddressEqual(operation.sender, wallet));
  if (own.length === 0) return skip("not_wallet_tx");
  const succeeded = own.filter((operation) => operation.success);
  if (succeeded.length === 0) return skip("tx_failed", "user operation reverted");
  const selfPaid = own.filter((operation) => !operation.sponsored);

  return {
    logs: operations.length === 1 ? receipt.logs : succeeded.flatMap((operation) => operation.logs),
    gasPaidByWallet: selfPaid.reduce((sum, operation) => sum + operation.gasCost, 0n),
    gasDeposits: [...new Set(selfPaid.map((operation) => operation.entryPoint))],
    valueSent: 0n,
  };
}

interface UserOperation {
  readonly entryPoint: Address;
  readonly sender: Address;
  readonly success: boolean;
  readonly sponsored: boolean;
  readonly gasCost: bigint;
  readonly logs: TransactionReceipt["logs"];
}

function userOperations(receipt: TransactionReceipt): UserOperation[] {
  const operations: UserOperation[] = [];
  let start = 0;
  receipt.logs.forEach((log, index) => {
    if (!ENTRY_POINTS.some((entryPoint) => isAddressEqual(log.address, entryPoint))) return;
    try {
      const decoded = decodeEventLog({
        abi: [userOperationEvent, beforeExecutionEvent],
        data: log.data,
        topics: log.topics,
      });
      if (decoded.eventName === "UserOperationEvent") {
        operations.push({
          entryPoint: log.address,
          sender: decoded.args.sender,
          success: decoded.args.success,
          sponsored: !isAddressEqual(decoded.args.paymaster, zeroAddress),
          gasCost: decoded.args.actualGasCost,
          logs: receipt.logs.slice(start, index + 1),
        });
      }
      start = index + 1;
    } catch {
      return;
    }
  });
  return operations;
}

function transactionFee(receipt: TransactionReceipt): bigint {
  const l1Fee = (receipt as { l1Fee?: bigint | null }).l1Fee ?? 0n;
  return (receipt.gasUsed ?? 0n) * (receipt.effectiveGasPrice ?? 0n) + l1Fee;
}

async function otherNativeLeg(
  client: BaseClient,
  receipt: TransactionReceipt,
  wallet: Address,
  action: WalletAction,
  deltas: readonly TokenDelta[]
): Promise<TokenDelta | Skip | undefined> {
  const sent = deltas.some((delta) => delta.delta < 0n);
  const received = deltas.some((delta) => delta.delta > 0n);
  if (sent && received) return undefined;
  if (!sent && !received && convertsItsOwnWeth(receipt, wallet)) return undefined;

  const change = await nativeBalanceChange(client, receipt, wallet, action);
  if (change === undefined && !sent && action.valueSent === 0n) {
    return skip("unpriceable", "the wallet's ETH movement could not be read");
  }
  const moved = change ?? -action.valueSent;
  const completesTheTrade = sent ? moved > 0n : moved < 0n;
  return completesTheTrade ? { token: NATIVE_TOKEN, delta: moved } : undefined;
}

async function nativeBalanceChange(
  client: BaseClient,
  receipt: TransactionReceipt,
  wallet: Address,
  { gasPaidByWallet, gasDeposits }: WalletAction
): Promise<bigint | undefined> {
  const heldAt = async (blockNumber: bigint): Promise<bigint> => {
    const amounts = await Promise.all([
      client.getBalance({ address: wallet, blockNumber }),
      ...gasDeposits.map((address) =>
        client.readContract({ address, abi: entryPointAbi, functionName: "balanceOf", args: [wallet], blockNumber })
      ),
    ]);
    return amounts.reduce((sum, amount) => sum + amount, 0n);
  };
  try {
    const [before, after] = await Promise.all([heldAt(receipt.blockNumber - 1n), heldAt(receipt.blockNumber)]);
    return after - before + gasPaidByWallet;
  } catch {
    return undefined;
  }
}

function convertsItsOwnWeth(receipt: TransactionReceipt, wallet: Address): boolean {
  return receipt.logs.some((log) => {
    if (!isAddressEqual(log.address, TOKENS.WETH.address as Address)) return false;
    try {
      const decoded = decodeEventLog({ abi: [wethWithdrawal, wethDeposit], data: log.data, topics: log.topics });
      const holder = decoded.eventName === "Withdrawal" ? decoded.args.src : decoded.args.dst;
      return isAddressEqual(holder, wallet);
    } catch {
      return false;
    }
  });
}

/**
 * Net ERC-20 movements for this wallet, plus native value.
 *
 * Netting per token matters: a swap router often moves a token through several
 * hops, and counting each `Transfer` separately would value the trade at a
 * multiple of what the user actually traded.
 */
function netTokenDeltas(receipt: TransactionReceipt, wallet: Address): TokenDelta[] {
  const byToken = new Map<string, bigint>();

  for (const log of receipt.logs) {
    let decoded;
    try {
      decoded = decodeEventLog({ abi: [transferEvent], data: log.data, topics: log.topics });
    } catch {
      continue; // not an ERC-20 Transfer
    }

    const { from, to, value } = decoded.args;
    const involvesWallet = isAddressEqual(from, wallet) || isAddressEqual(to, wallet);
    if (!involvesWallet) continue;

    // A token that transfers to and from the same wallet nets to zero, correctly.
    const signed = isAddressEqual(to, wallet) ? value : -value;
    const key = log.address.toLowerCase();
    byToken.set(key, (byToken.get(key) ?? 0n) + signed);
  }

  const deltas = [...byToken.entries()]
    .filter(([, delta]) => delta !== 0n)
    .map(([token, delta]) => ({ token: token as Address, delta }));

  const native = nativeLeg(receipt, deltas);
  return native ? [...deltas, native] : deltas;
}

/**
 * The wallet's native ETH leg, which no `Transfer` event records.
 *
 * A router paying out ETH unwraps WETH and sends the ETH by internal call; a
 * router taking ETH wraps it. Neither emits a `Transfer` for the wallet, so a
 * USDC-for-ETH buy looked like USDC leaving with nothing coming back, which is
 * a send, and an ETH-for-USDC sell looked like money arriving from nowhere.
 * WETH's own `Withdrawal` and `Deposit` events are in the receipt, so the leg
 * is read from there, and only to complete a one-sided trade: a wallet that
 * already has tokens moving both ways has its two legs.
 */
function nativeLeg(receipt: TransactionReceipt, deltas: readonly TokenDelta[]): TokenDelta | undefined {
  const sent = deltas.some((delta) => delta.delta < 0n);
  const received = deltas.some((delta) => delta.delta > 0n);
  if (sent === received) return undefined;

  let unwrapped = 0n;
  let wrapped = 0n;
  for (const log of receipt.logs) {
    if (!isAddressEqual(log.address, TOKENS.WETH.address as Address)) continue;
    try {
      const decoded = decodeEventLog({ abi: [wethWithdrawal, wethDeposit], data: log.data, topics: log.topics });
      if (decoded.eventName === "Withdrawal") unwrapped += decoded.args.wad;
      else wrapped += decoded.args.wad;
    } catch {
      continue; // a WETH Transfer or Approval
    }
  }

  // Only tokens left: ETH that WETH paid out is what came back.
  if (sent && unwrapped > 0n) return { token: NATIVE_TOKEN, delta: unwrapped };
  // Only tokens arrived: ETH that was wrapped is what paid for them.
  if (received && wrapped > 0n) return { token: NATIVE_TOKEN, delta: -wrapped };
  return undefined;
}

/**
 * Every address this transaction meaningfully involved.
 *
 * Contracts that were called or emitted logs, *and* the counterparties of any
 * token transfer. The counterparties matter: in `USDC.transfer(reserve, 20)`
 * the reserve is an argument, so it appears only inside the `Transfer` event,
 * never as `receipt.to` or as a log address. A recursion guard that checks only
 * the called contracts cannot see a save at all, and then every save looks like
 * an ordinary send and triggers another one.
 */
function collectTouchedAddresses(receipt: TransactionReceipt, wallet: Address): Address[] {
  const addresses = new Set<string>();
  if (receipt.to) addresses.add(receipt.to.toLowerCase());

  for (const log of receipt.logs) {
    addresses.add(log.address.toLowerCase());

    try {
      const decoded = decodeEventLog({ abi: [transferEvent], data: log.data, topics: log.topics });
      const { from, to } = decoded.args;
      // Only the other side of the wallet's own transfers. Unrelated parties in
      // the same transaction are not STAQ's business.
      if (isAddressEqual(from, wallet)) addresses.add(to.toLowerCase());
      if (isAddressEqual(to, wallet)) addresses.add(from.toLowerCase());
    } catch {
      continue; // not an ERC-20 Transfer
    }
  }

  return [...addresses] as Address[];
}

function paysOutIndex(receipt: TransactionReceipt, wallet: Address, indexTokens: readonly Address[]): boolean {
  if (indexTokens.length === 0) return false;
  return receipt.logs.some((log) => {
    try {
      const { from, to } = decodeEventLog({ abi: [transferEvent], data: log.data, topics: log.topics }).args;
      return isAddressEqual(to, wallet) && indexTokens.some((index) => isAddressEqual(from, index));
    } catch {
      return false;
    }
  });
}

function deliversToStaq(
  receipt: TransactionReceipt,
  staqAddresses: readonly Address[],
  indexTokens: readonly Address[]
): boolean {
  return receipt.logs.some((log) => {
    try {
      const { from, to } = decodeEventLog({ abi: [transferEvent], data: log.data, topics: log.topics }).args;
      const isOurDelivery =
        isAddressEqual(from, UNISWAP_V4.universalRouter) || indexTokens.some((token) => isAddressEqual(log.address, token));
      return isOurDelivery && staqAddresses.some((staq) => isAddressEqual(to, staq));
    } catch {
      return false;
    }
  });
}

function reportsToStaq(receipt: TransactionReceipt, wallet: Address): boolean {
  return receipt.logs.some((log) => {
    if (!isAddressEqual(log.address, TOKENS.USDC.address)) return false;
    try {
      const { from, to } = decodeEventLog({ abi: [transferEvent], data: log.data, topics: log.topics }).args;
      const paidBySwap = isAddressEqual(from, UNISWAP_V4.universalRouter) || isAddressEqual(from, wallet);
      return paidBySwap && isAddressEqual(to, STAQ_FEE_SAFE);
    } catch {
      return false;
    }
  });
}

/**
 * Classify the transaction from what actually moved.
 *
 * The agent's `intent` is accepted only as a tie-breaker between buy and sell,
 * because that distinction genuinely lives in what the user said. It can never
 * turn an outflow into an inflow: direction comes from the chain.
 */
export function classify(
  tx: VerifiedTx,
  stableTokens: readonly Address[],
  intent?: TxType
): TxType | Skip {
  const outflows = tx.deltas.filter((delta) => delta.delta < 0n);
  const inflows = tx.deltas.filter((delta) => delta.delta > 0n);

  if (outflows.length === 0) return skip("ineligible_type", "no outflow from the wallet");

  // Outflow with no matching inflow is a send, whatever the agent calls it.
  if (inflows.length === 0) return "send";

  if (intent === "buy" || intent === "sell") return intent;

  // Without an intent: swapping into a stablecoin is taking money off the table.
  const intoStable = inflows.some((inflow) =>
    stableTokens.some((stable) => isAddressEqual(inflow.token, stable))
  );
  return intoStable ? "sell" : "buy";
}

/** The leg of the trade to value: what left the wallet, gas excluded. */
export function valuableOutflows(tx: VerifiedTx): TokenDelta[] {
  return tx.deltas
    .filter((delta) => delta.delta < 0n)
    .map((delta) => ({ token: delta.token, delta: -delta.delta }));
}

export { NATIVE_TOKEN, isNativeToken };
