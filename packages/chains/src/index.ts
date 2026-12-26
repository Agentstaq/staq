import type { Address, Hash, Hex } from "viem";
import { erc20Abi, getAddress } from "viem";
import {
  isSkip,
  minimumIndexBuy,
  skip,
  type AssetSpec,
  type IndexBuyTerms,
  type IndexNav,
  type Skip,
  type TokenBaseUnits,
  type UsdMicros,
} from "@staq/core";
import { ALLOCATION_PRIORITY, BASE_CHAIN_ID, FEEDS, FUNDING_PRIORITY, TOKENS } from "./addresses.ts";
import { createBaseClient, type BaseClient, type ClientConfig } from "./client.ts";
import { readAllowance, readBalances } from "./balances.ts";
import { BasePriceOracle, type PriceOracle } from "./pricing.ts";
import { classify, valuableOutflows, verifySourceTx, type VerifiedTx } from "./verify.ts";
import { computeRef } from "./ref.ts";
import { readIndexBuyTerms, readIndexHolding, readIndexNav, type IndexHolding } from "./bankrIndex.ts";
import { previewIndexRedeem, type RedeemedStock } from "./indexRedeem.ts";
import { readIndexComposition, type IndexComposition } from "./indexComposition.ts";
import { readStaqIndexPool } from "./staqIndex.ts";
import {
  quoteIndexBuy,
  readBuyAllowance,
  type BuyAllowance,
  type IndexBuyPool,
  type IndexBuyQuote,
} from "./indexRouter.ts";

export * from "./addresses.ts";
export * from "./client.ts";
export * from "./balances.ts";
export * from "./pricing.ts";
export * from "./verify.ts";
export * from "./ref.ts";
export * from "./bankrIndex.ts";
export * from "./indexRouter.ts";
export * from "./indexRedeem.ts";
export * from "./indexComposition.ts";
export * from "./staqIndex.ts";
export * from "./tokenLabel.ts";

/**
 * One chain, one adapter.
 *
 * Everything chain-specific lives behind this interface so the engine above it
 * never imports viem and never learns what Base is. Adding Robinhood Chain,
 * Solana or Hyperliquid later means writing one of these, not touching the
 * money logic.
 */
export interface ChainAdapter {
  readonly chainId: number;
  readonly assets: readonly AssetSpec[];
  readonly client: BaseClient;

  verifySourceTx(
    wallet: Address,
    txHash: Hash,
    extraStaqAddresses?: readonly Address[]
  ): Promise<VerifiedTx | Skip>;
  /** USD value of the trade, valued on the leg we can price most reliably. */
  valueTrade(tx: VerifiedTx, oracle: PriceOracle): Promise<UsdMicros | Skip>;
  balances(wallet: Address, blockNumber?: bigint): Promise<Map<Address, bigint>>;
  allowance(token: Address, owner: Address, spender: Address): Promise<bigint>;
  oracleAt(nowSeconds: bigint): PriceOracle & { sources(): string[] };
  ref(txHash: Hash): Hash;
  indexBuyTerms(index: Address): Promise<IndexBuyTerms | Skip>;
  indexBuyMinimum(index: Address): Promise<TokenBaseUnits | Skip>;
  staqIndexPool(index: Address, salt: Hex | undefined): Promise<IndexBuyPool | Skip>;
  quoteIndexBuy(pool: IndexBuyPool, amountIn: TokenBaseUnits): Promise<IndexBuyQuote | Skip>;
  buyAllowance(wallet: Address): Promise<BuyAllowance | Skip>;
  indexHolding(index: Address, holder: Address): Promise<IndexHolding | Skip>;
  indexNav(index: Address): Promise<IndexNav | Skip>;
  previewIndexRedeem(index: Address, shares: bigint): Promise<RedeemedStock[] | Skip>;
  indexComposition(index: Address): Promise<IndexComposition | Skip>;
}

/**
 * Minimal StaqHub ABI.
 *
 * `allocate` and `allocateNative` are here for activation, not for saving:
 * saving is a plain transfer so that it works under Bankr's default security
 * settings. These are the only calls that deploy a user's reserve clone, so a
 * reserve that has only ever received transfers needs one of them before any
 * call to it can do anything.
 *
 * Neither takes a destination. The hub sends to `reserveOf(msg.sender)`,
 * derived on chain from the caller, so no calldata this service produces can
 * point either of them at another address. That is the same property that
 * makes `claim()` safe.
 */
export const staqHubAbi = [
  {
    type: "function",
    name: "reserveOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "refUsed",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "ref", type: "bytes32" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "allocate",
    stateMutability: "nonpayable",
    inputs: [
      { name: "token", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "ref", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "allocateNative",
    stateMutability: "payable",
    inputs: [{ name: "ref", type: "bytes32" }],
    outputs: [],
  },
] as const;

export interface BaseAdapterConfig extends ClientConfig {
  /** The deployed StaqHub. Reserve addresses are derived from it, never stored. */
  readonly hubAddress?: Address;
  /** Addresses STAQ controls on this chain: reserves, and any hub or router. */
  readonly staqAddresses: readonly Address[];
  readonly indexTokens?: readonly Address[];
  readonly receiptTimeoutMs?: number;
}

export class BaseAdapter implements ChainAdapter {
  readonly chainId = BASE_CHAIN_ID;
  readonly assets: readonly AssetSpec[] = ALLOCATION_PRIORITY;
  /** What may fund a save. Narrower than `assets`: stablecoins only. */
  readonly fundingAssets: readonly AssetSpec[] = FUNDING_PRIORITY;
  readonly client: BaseClient;

  private readonly config: BaseAdapterConfig;
  private readonly staqIndexPasses = new Map<string, IndexBuyPool>();

  constructor(config: BaseAdapterConfig) {
    this.config = config;
    this.client = createBaseClient(config);
  }

  async verifySourceTx(
    wallet: Address,
    txHash: Hash,
    extraStaqAddresses: readonly Address[] = []
  ): Promise<VerifiedTx | Skip> {
    return verifySourceTx(this.client, wallet, txHash, this.chainId, {
      staqAddresses: [...this.config.staqAddresses, ...extraStaqAddresses],
      ...(this.config.indexTokens === undefined ? {} : { indexTokens: this.config.indexTokens }),
      ...(this.config.receiptTimeoutMs === undefined
        ? {}
        : { receiptTimeoutMs: this.config.receiptTimeoutMs }),
    });
  }

  /**
   * Value the trade.
   *
   * Spec sections 5 and 8 are explicit that the asset being traded does not
   * have to be one STAQ supports: what matters is whether the transaction has a
   * determinable value. So this values whichever leg it can.
   *
   * Outflow first, because that is what the user spent. If any outflow is
   * unpriceable (selling a memecoin, say) the whole outflow leg is abandoned
   * rather than partially summed, since a partial sum would understate the
   * trade and quietly save less than the user's rule. The inflow leg is then
   * tried instead: selling an unsupported token for USDC is worth the USDC
   * received.
   *
   * A transaction with neither leg priceable, such as sending an unsupported
   * token to a friend, is a skip. Pricing arbitrary tokens needs a liquidity-
   * aware price source, which is not something to guess at.
   */
  async valueTrade(tx: VerifiedTx, oracle: PriceOracle): Promise<UsdMicros | Skip> {
    const outflows = valuableOutflows(tx);
    if (outflows.length === 0) return skip("unpriceable", "no outflow");

    const outflowValue = await this.sumLeg(outflows, oracle);
    if (!isSkip(outflowValue)) return outflowValue;

    const inflows = tx.deltas
      .filter((delta) => delta.delta > 0n)
      .map((delta) => ({ token: delta.token, delta: delta.delta }));

    if (inflows.length === 0) return outflowValue;

    const inflowValue = await this.sumLeg(inflows, oracle);
    if (!isSkip(inflowValue)) return inflowValue;

    return skip("unpriceable", "neither leg could be priced");
  }

  /** Sum one leg, or skip if any part of it cannot be priced. */
  private async sumLeg(
    movements: readonly { token: Address; delta: bigint }[],
    oracle: PriceOracle
  ): Promise<UsdMicros | Skip> {
    let total: UsdMicros = 0n;

    for (const movement of movements) {
      const value = await oracle.usdValueOf(movement.token, movement.delta);
      if (isSkip(value)) return value;
      total += value;
    }

    return total > 0n ? total : skip("unpriceable", "leg valued at zero");
  }

  async balances(wallet: Address, blockNumber?: bigint): Promise<Map<Address, bigint>> {
    return readBalances(
      this.client,
      wallet,
      this.assets.map((asset) => ({
        address: asset.address as Address,
        symbol: asset.symbol,
        decimals: asset.decimals,
        isNative: asset.isNative,
      })),
      blockNumber
    );
  }

  async allowance(token: Address, owner: Address, spender: Address): Promise<bigint> {
    return readAllowance(this.client, token, owner, spender);
  }

  oracleAt(nowSeconds: bigint) {
    return new BasePriceOracle(this.client, nowSeconds);
  }

  ref(txHash: Hash): Hash {
    return computeRef(this.chainId, txHash);
  }

  /**
   * The user's reserve address, read from the hub.
   *
   * Asked of the chain rather than computed here, so the address the API hands
   * out is by construction the same one the contract would send funds to. A
   * local CREATE2 prediction that drifted from the deployed hub would point
   * savings at an address nobody controls.
   */
  /** The deployed hub, for callers that must build a call to it. */
  get hub(): Address | undefined {
    return this.config.hubAddress;
  }

  async reserveOf(wallet: Address): Promise<Address> {
    if (!this.config.hubAddress) throw new Error("hubAddress is not configured");
    return this.client.readContract({
      address: this.config.hubAddress,
      abi: staqHubAbi,
      functionName: "reserveOf",
      args: [wallet],
    });
  }

  async refUsed(wallet: Address, ref: Hash): Promise<boolean> {
    if (!this.config.hubAddress) throw new Error("hubAddress is not configured");
    return this.client.readContract({
      address: this.config.hubAddress,
      abi: staqHubAbi,
      functionName: "refUsed",
      args: [wallet, ref],
    });
  }

  indexBuyTerms(index: Address): Promise<IndexBuyTerms | Skip> {
    return readIndexBuyTerms(this.client, index);
  }

  async indexBuyMinimum(index: Address): Promise<TokenBaseUnits | Skip> {
    const terms = await readIndexBuyTerms(this.client, index);
    return isSkip(terms) ? terms : minimumIndexBuy(terms);
  }

  async staqIndexPool(index: Address, salt: Hex | undefined): Promise<IndexBuyPool | Skip> {
    const key = `${index}:${salt}`.toLowerCase();
    const passed = this.staqIndexPasses.get(key);
    if (passed !== undefined) return passed;
    const checked = await readStaqIndexPool(this.client, index, salt);
    if (!isSkip(checked)) this.staqIndexPasses.set(key, checked);
    return checked;
  }

  quoteIndexBuy(pool: IndexBuyPool, amountIn: TokenBaseUnits): Promise<IndexBuyQuote | Skip> {
    return quoteIndexBuy(this.client, pool, amountIn);
  }

  buyAllowance(wallet: Address): Promise<BuyAllowance | Skip> {
    return readBuyAllowance(this.client, wallet);
  }

  indexHolding(index: Address, holder: Address): Promise<IndexHolding | Skip> {
    return readIndexHolding(this.client, index, holder);
  }

  indexNav(index: Address): Promise<IndexNav | Skip> {
    return readIndexNav(this.client, index);
  }

  previewIndexRedeem(index: Address, shares: bigint): Promise<RedeemedStock[] | Skip> {
    return previewIndexRedeem(this.client, index, shares);
  }

  indexComposition(index: Address): Promise<IndexComposition | Skip> {
    return readIndexComposition(this.client, index);
  }

  /**
   * Confirm the pinned addresses are what we think they are.
   *
   * Called at boot and surfaced on `/v1/health`. A checked-in address that
   * silently points at the wrong token would misvalue every save; asking the
   * chain costs one multicall and turns that into a startup failure.
   */
  async verifyPinnedAddresses(): Promise<{ ok: boolean; problems: string[] }> {
    const problems: string[] = [];

    for (const token of [TOKENS.USDC, TOKENS.USDT, TOKENS.WETH]) {
      try {
        const [symbol, decimals] = await Promise.all([
          this.client.readContract({ address: token.address, abi: erc20Abi, functionName: "symbol" }),
          this.client.readContract({ address: token.address, abi: erc20Abi, functionName: "decimals" }),
        ]);
        if (symbol !== token.symbol) problems.push(`${token.symbol}: on-chain symbol is ${symbol}`);
        if (decimals !== token.decimals) problems.push(`${token.symbol}: decimals ${decimals}`);
      } catch (cause) {
        problems.push(`${token.symbol}: unreadable at ${token.address}`);
      }
    }

    try {
      const description = await this.client.readContract({
        address: FEEDS.ethUsd,
        abi: [
          {
            type: "function",
            name: "description",
            stateMutability: "view",
            inputs: [],
            outputs: [{ name: "", type: "string" }],
          },
        ] as const,
        functionName: "description",
      });
      if (!description.includes("ETH")) problems.push(`ETH/USD feed describes itself as ${description}`);
    } catch {
      problems.push("ETH/USD feed unreadable");
    }

    return { ok: problems.length === 0, problems };
  }
}

export { classify, getAddress };
export type { VerifiedTx, PriceOracle, TokenBaseUnits };
export * from "./code.ts";
