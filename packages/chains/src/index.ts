import type { Address, Hash } from "viem";
import { erc20Abi, getAddress } from "viem";
import { isSkip, type AssetSpec, type Skip, type TokenBaseUnits, type UsdMicros } from "@staq/core";
import { ALLOCATION_PRIORITY, BASE_CHAIN_ID, FEEDS, TOKENS } from "./addresses.ts";
import { createBaseClient, type BaseClient, type ClientConfig } from "./client.ts";
import { readAllowance, readBalances } from "./balances.ts";
import { BasePriceOracle, type PriceOracle } from "./pricing.ts";
import { classify, valuableOutflows, verifySourceTx, type VerifiedTx } from "./verify.ts";
import { computeRef } from "./ref.ts";

export * from "./addresses.ts";
export * from "./client.ts";
export * from "./balances.ts";
export * from "./pricing.ts";
export * from "./verify.ts";
export * from "./ref.ts";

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
}

/** Minimal StaqHub ABI: the reserve address derivation. */
export const staqHubAbi = [
  {
    type: "function",
    name: "reserveOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "address" }],
  },
] as const;

export interface BaseAdapterConfig extends ClientConfig {
  /** The deployed StaqHub. Reserve addresses are derived from it, never stored. */
  readonly hubAddress?: Address;
  /** Addresses STAQ controls on this chain: reserves, and any hub or router. */
  readonly staqAddresses: readonly Address[];
  readonly receiptTimeoutMs?: number;
}

export class BaseAdapter implements ChainAdapter {
  readonly chainId = BASE_CHAIN_ID;
  readonly assets: readonly AssetSpec[] = ALLOCATION_PRIORITY;
  readonly client: BaseClient;

  private readonly config: BaseAdapterConfig;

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
      ...(this.config.receiptTimeoutMs === undefined
        ? {}
        : { receiptTimeoutMs: this.config.receiptTimeoutMs }),
    });
  }

  /**
   * Value the trade from what left the wallet.
   *
   * Only outflows are valued, and only in supported assets: an unpriceable
   * outflow makes the whole trade unpriceable rather than being quietly counted
   * as zero, which would understate the save.
   */
  async valueTrade(tx: VerifiedTx, oracle: PriceOracle): Promise<UsdMicros | Skip> {
    const outflows = valuableOutflows(tx);
    if (outflows.length === 0) return { kind: "skip", reason: "unpriceable", detail: "no outflow" };

    let total: UsdMicros = 0n;
    for (const outflow of outflows) {
      const value = await oracle.usdValueOf(outflow.token, outflow.delta);
      if (isSkip(value)) return value;
      total += value;
    }

    return total;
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
  async reserveOf(wallet: Address): Promise<Address> {
    if (!this.config.hubAddress) throw new Error("hubAddress is not configured");
    return this.client.readContract({
      address: this.config.hubAddress,
      abi: staqHubAbi,
      functionName: "reserveOf",
      args: [wallet],
    });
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
