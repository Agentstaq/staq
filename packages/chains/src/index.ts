import { UsdMicros, TokenBaseUnits, SkipResult } from "@staq/core";

export type Address = `0x${string}`;
export type Hash = `0x${string}`;

export interface VerifiedTx {
  txHash: Hash;
  sender: Address;
  chainId: number;
  blockNumber: bigint;
  success: boolean;
  isCrossChain: boolean;
  value: bigint;
}

export interface Asset {
  address: Address;
  symbol: string;
  decimals: number;
}

export interface ChainAdapter {
  readonly chainId: number;
  readonly assets: readonly Asset[];

  /**
   * Verifies a source transaction from its receipt.
   */
  verifySourceTx(wallet: Address, txHash: Hash): Promise<VerifiedTx | SkipResult>;

  /**
   * Prices the transaction in USD micros.
   */
  value(tx: VerifiedTx): Promise<UsdMicros | SkipResult>;

  /**
   * Fetches token balances for a given wallet.
   */
  balances(wallet: Address): Promise<Map<Address, bigint>>;

  /**
   * Computes the token amount from USD, checking price feeds.
   */
  toTokenAmount(asset: Asset, usd: UsdMicros): Promise<TokenBaseUnits | SkipResult>;

  /**
   * Resolves the deterministic reserve address for a wallet.
   */
  reserveOf(wallet: Address): Address;

  /**
   * Checks if the transaction touches STAQ contracts (recursion guard).
   */
  isStaqTx(tx: VerifiedTx): boolean;
}
