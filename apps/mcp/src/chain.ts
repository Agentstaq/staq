import {
  decodeEventLog,
  erc20Abi,
  isAddressEqual,
  parseAbi,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { BaseAdapter, classify, computeRef, BASE_CHAIN_ID, TOKENS, UNISWAP_V4, type IndexComposition } from "@staq/chains";
import { isSkip, type Skip, type TxType } from "@staq/core";
import { erc4626Abi } from "@staq/morpho";
import {
  FEE_RECIPIENT,
  SWAP_TOKENS,
  WETH,
  bestQuote,
  planSwap,
  type SwapPlan,
  type SwapRefusal,
  type SwapRequest,
  type TokenSymbol,
} from "@staq/swap";
import { reserveAbi, type Call } from "./calls.ts";
import { HUB, STOCKS_INDEX, USDC, VAULT } from "./pins.ts";

const hubEvents = parseAbi([
  "event Allocated(address indexed owner, address indexed token, uint256 amount, bytes32 indexed ref)",
]);
const transferEvents = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const wethEvents = parseAbi(["event Withdrawal(address indexed src, uint256 wad)"]);
const feeAbi = parseAbi(["function feeBps() view returns (uint256)"]);

const RECEIPT_WAIT_MS = 20_000;
const SAMPLE_STOCKS_BUY = 20_000_000n;

export interface OtherToken {
  readonly address: Address;
  readonly symbol: string;
  readonly decimals: number;
  readonly amount: bigint;
}

export interface Savings {
  readonly idleUsdc: bigint;
  readonly shares: bigint;
  readonly vaultValue: bigint;
  readonly vaultLiquid: bigint;
  readonly principal: bigint;
  readonly feeBps: bigint;
  readonly others: readonly OtherToken[];
}

export interface Account {
  readonly wallet: Address;
  readonly reserve: Address;
  readonly open: boolean;
  readonly walletUsdc: bigint;
  readonly walletEth: bigint;
  readonly budget: bigint;
  readonly savings: Savings;
}

export interface Trade {
  readonly type: TxType;
  readonly usdMicros: bigint;
  readonly pricedByFeed: boolean;
}

export type Simulation =
  | { readonly ok: true; readonly gasUsed: readonly bigint[] }
  | { readonly ok: false; readonly failedAt: number; readonly reason: string };

export interface SavedInTx {
  readonly ref: Hash;
  readonly amount: bigint;
}

export type Received = Partial<Record<TokenSymbol, bigint>>;

export interface Stocks {
  readonly composition: IndexComposition;
  readonly inWallet: bigint;
  readonly canBuyNow: boolean;
}

export type TxOutcome =
  | { readonly status: "pending" }
  | { readonly status: "failed" }
  | {
      readonly status: "success";
      readonly saves: readonly SavedInTx[];
      readonly withdrawnUsdc: bigint;
      readonly withdrewOther: boolean;
      readonly invested: bigint;
      readonly savedBySwap: bigint;
      readonly stocksSaved: bigint;
      readonly swapFee: bigint;
      readonly received: Received;
    };

export interface Chain {
  account(wallet: Address): Promise<Account>;
  trade(wallet: Address, reserve: Address, tx: Hash): Promise<Trade | Skip>;
  alreadySaved(wallet: Address, ref: Hash): Promise<boolean>;
  simulate(wallet: Address, calls: readonly Call[]): Promise<Simulation>;
  outcome(wallet: Address, reserve: Address, tx: Hash): Promise<TxOutcome>;
  sharesToWithdraw(assets: bigint): Promise<bigint>;
  planSwap(request: Omit<SwapRequest, "nowSeconds">): Promise<SwapPlan | SwapRefusal>;
  stocks(wallet: Address | undefined): Promise<Stocks | Skip>;
}

export const tradeRef = (tx: Hash): Hash => computeRef(BASE_CHAIN_ID, tx);

const EMPTY: Savings = {
  idleUsdc: 0n,
  shares: 0n,
  vaultValue: 0n,
  vaultLiquid: 0n,
  principal: 0n,
  feeBps: 0n,
  others: [],
};

export class BaseChain implements Chain {
  private readonly adapter: BaseAdapter;

  constructor(rpcUrls: readonly string[]) {
    this.adapter = new BaseAdapter({
      rpcUrls,
      hubAddress: HUB,
      staqAddresses: [HUB],
      indexTokens: [STOCKS_INDEX],
      receiptTimeoutMs: RECEIPT_WAIT_MS,
    });
  }

  async account(wallet: Address): Promise<Account> {
    const { client } = this.adapter;
    const reserve = await this.adapter.reserveOf(wallet);
    const [code, walletUsdc, walletEth, budget] = await Promise.all([
      client.getCode({ address: reserve }),
      client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }),
      client.getBalance({ address: wallet }),
      this.adapter.allowance(USDC, wallet, HUB),
    ]);
    const open = code !== undefined && code !== "0x";
    if (open) await this.requireOwner(reserve, wallet);
    const savings = open ? await this.savings(reserve) : EMPTY;
    return { wallet, reserve, open, walletUsdc, walletEth, budget, savings };
  }

  async trade(wallet: Address, reserve: Address, tx: Hash): Promise<Trade | Skip> {
    const verified = await this.adapter.verifySourceTx(wallet, tx, [reserve]);
    if (isSkip(verified)) return verified;
    const type = classify(verified, [TOKENS.USDC.address, TOKENS.USDT.address]);
    if (isSkip(type)) return type;
    const oracle = this.adapter.oracleAt(BigInt(Math.floor(Date.now() / 1000)));
    const usdMicros = await this.adapter.valueTrade(verified, oracle);
    if (isSkip(usdMicros)) return usdMicros;
    return { type, usdMicros, pricedByFeed: oracle.sources().some((source) => source.endsWith(":chainlink")) };
  }

  alreadySaved(wallet: Address, ref: Hash): Promise<boolean> {
    return this.adapter.refUsed(wallet, ref);
  }

  async simulate(wallet: Address, calls: readonly Call[]): Promise<Simulation> {
    const { results } = await this.adapter.client.simulateCalls({
      account: wallet,
      calls: calls.map((call) => ({ to: call.to, data: call.data, value: call.value ?? 0n })),
    });
    const failedAt = results.findIndex((result) => result.status !== "success");
    if (failedAt === -1) return { ok: true, gasUsed: results.map((result) => result.gasUsed) };
    return { ok: false, failedAt, reason: revertReason(results[failedAt]?.error) };
  }

  async outcome(wallet: Address, reserve: Address, tx: Hash): Promise<TxOutcome> {
    const receipt = await this.adapter.client
      .waitForTransactionReceipt({ hash: tx, timeout: RECEIPT_WAIT_MS, confirmations: 1 })
      .catch(() => undefined);
    if (receipt === undefined) return { status: "pending" };
    if (receipt.status !== "success") return { status: "failed" };
    return { status: "success", ...readOutcome(receipt.logs, wallet, reserve) };
  }

  sharesToWithdraw(assets: bigint): Promise<bigint> {
    return this.adapter.client.readContract({
      address: VAULT,
      abi: parseAbi(["function previewWithdraw(uint256 assets) view returns (uint256)"]),
      functionName: "previewWithdraw",
      args: [assets],
    });
  }

  async planSwap(request: Omit<SwapRequest, "nowSeconds">): Promise<SwapPlan | SwapRefusal> {
    const { timestamp } = await this.adapter.client.getBlock();
    return planSwap(this.adapter.client, { ...request, nowSeconds: timestamp });
  }

  async stocks(wallet: Address | undefined): Promise<Stocks | Skip> {
    const [composition, inWallet, sample] = await Promise.all([
      this.adapter.indexComposition(STOCKS_INDEX),
      wallet === undefined
        ? 0n
        : this.adapter.client.readContract({
            address: STOCKS_INDEX,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [wallet],
          }),
      bestQuote(this.adapter.client, "DOZEN", "buy", SAMPLE_STOCKS_BUY),
    ]);
    if (isSkip(composition)) return composition;
    return { composition, inWallet, canBuyNow: typeof sample !== "string" };
  }

  private async requireOwner(reserve: Address, wallet: Address): Promise<void> {
    const owner = await this.adapter.client.readContract({ address: reserve, abi: reserveAbi, functionName: "owner" });
    if (!isAddressEqual(owner, wallet)) throw new Error("the savings account belongs to another wallet");
  }

  private async savings(reserve: Address): Promise<Savings> {
    const { client } = this.adapter;
    const [balances, stocks, shares, vaultLiquid, principal, feeConfig] = await Promise.all([
      this.adapter.balances(reserve),
      client.readContract({ address: STOCKS_INDEX, abi: erc20Abi, functionName: "balanceOf", args: [reserve] }),
      client.readContract({ address: VAULT, abi: erc4626Abi, functionName: "balanceOf", args: [reserve] }),
      client.readContract({ address: VAULT, abi: erc4626Abi, functionName: "maxWithdraw", args: [reserve] }),
      client.readContract({ address: reserve, abi: reserveAbi, functionName: "vaultPrincipal", args: [VAULT] }),
      client.readContract({ address: reserve, abi: reserveAbi, functionName: "feeConfig" }),
    ]);
    const [vaultValue, feeBps] = await Promise.all([
      shares === 0n
        ? 0n
        : client.readContract({ address: VAULT, abi: erc4626Abi, functionName: "previewRedeem", args: [shares] }),
      client.readContract({ address: feeConfig, abi: feeAbi, functionName: "feeBps" }),
    ]);
    const others = this.adapter.assets
      .filter((asset) => !isAddressEqual(asset.address as Address, USDC))
      .map((asset) => ({
        address: asset.address as Address,
        symbol: asset.symbol,
        decimals: asset.decimals,
        amount: balances.get(asset.address as Address) ?? 0n,
      }))
      .concat({ address: STOCKS_INDEX, symbol: "DOZEN", decimals: 18, amount: stocks })
      .filter((token) => token.amount > 0n);
    return { idleUsdc: balances.get(USDC) ?? 0n, shares, vaultValue, vaultLiquid, principal, feeBps, others };
  }
}

function revertReason(error: unknown): string {
  const text = error instanceof Error ? ((error as { shortMessage?: string }).shortMessage ?? error.message) : "it reverted";
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  return (lines.at(-1) ?? "it reverted").slice(0, 160);
}

interface Log {
  readonly address: Address;
  readonly topics: readonly Hex[];
  readonly data: Hex;
}

const SYMBOL_OF = new Map(Object.values(SWAP_TOKENS).map((token) => [token.address.toLowerCase(), token.symbol]));
const { universalRouter } = UNISWAP_V4;

export function readOutcome(logs: readonly Log[], wallet: Address, reserve: Address) {
  const saves: SavedInTx[] = [];
  let withdrawnUsdc = 0n;
  let withdrewOther = false;
  let invested = 0n;
  let paidIntoSavings = 0n;
  let stocksSaved = 0n;
  let swapFee = 0n;
  const received: Received = {};
  const receive = (symbol: TokenSymbol, amount: bigint) => (received[symbol] = (received[symbol] ?? 0n) + amount);

  for (const log of logs) {
    const topics = log.topics as [Hex, ...Hex[]];
    if (isAddressEqual(log.address, HUB)) {
      const event = attempt(() => decodeEventLog({ abi: hubEvents, data: log.data, topics }));
      if (event && isAddressEqual(event.args.owner, wallet) && isAddressEqual(event.args.token, USDC)) {
        saves.push({ ref: event.args.ref, amount: event.args.amount });
      }
      continue;
    }
    if (isAddressEqual(log.address, reserve)) {
      const event = attempt(() => decodeEventLog({ abi: reserveAbi, data: log.data, topics }));
      if (event?.eventName === "Claimed") {
        if (isAddressEqual(event.args.token, USDC)) withdrawnUsdc += event.args.amount;
        else withdrewOther = true;
      }
      if (event?.eventName === "Invested") invested += event.args.assets;
      continue;
    }
    if (isAddressEqual(log.address, WETH)) {
      const event = attempt(() => decodeEventLog({ abi: wethEvents, data: log.data, topics }));
      if (event && isAddressEqual(event.args.src, universalRouter)) receive("ETH", event.args.wad);
    }
    const symbol = SYMBOL_OF.get(log.address.toLowerCase());
    if (symbol === undefined) continue;
    const moved = attempt(() => decodeEventLog({ abi: transferEvents, data: log.data, topics }));
    if (moved === undefined) continue;
    const { from, to, value } = moved.args;
    const oursToGive = isAddressEqual(from, wallet) || isAddressEqual(from, universalRouter);
    if (isAddressEqual(to, wallet) && !isAddressEqual(from, reserve)) receive(symbol, value);
    if (isAddressEqual(to, reserve) && symbol === "DOZEN") stocksSaved += value;
    if (isAddressEqual(to, reserve) && symbol === "USDC" && oursToGive) paidIntoSavings += value;
    if (isAddressEqual(to, FEE_RECIPIENT) && symbol === "USDC" && oursToGive) swapFee += value;
  }

  const savedByHub = saves.reduce((sum, save) => sum + save.amount, 0n);
  const savedBySwap = paidIntoSavings > savedByHub ? paidIntoSavings - savedByHub : 0n;
  return { saves, withdrawnUsdc, withdrewOther, invested, savedBySwap, stocksSaved, swapFee, received };
}

function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

