import { base } from "viem/chains";
import type { Address, PublicClient } from "viem";
import {
  DynamicServerWalletSigner,
  EnvKeyShareStore,
  type DynamicSigningClient,
  type ReserveSigner,
} from "@staq/reserve";
import type { SignerFactory } from "./service.ts";

/**
 * The operator signer, backed by a Dynamic server wallet.
 *
 * One operator serves every reserve: `StaqReserve.operator` is immutable in
 * the implementation that all clones share, so there is exactly one address
 * on chain that can move funds into a vault. The factory takes a reserve
 * argument to satisfy the interface and ignores it.
 *
 * Nothing here decides what may be signed. That is `PolicyEnforcingSigner`'s
 * job, and the service wraps this before anything reaches it.
 */

export interface DynamicOperatorFactoryDeps {
  readonly client: DynamicSigningClient;
  readonly authToken: string;
  readonly walletMetadata: { accountAddress: Address };
  readonly keyShares: EnvKeyShareStore;
  readonly publicClient: PublicClient;
  readonly rpcUrl: string;
}

export class DynamicOperatorSignerFactory implements SignerFactory {
  private readonly deps: DynamicOperatorFactoryDeps;
  /** Authentication is done once and reused, not repeated per signature. */
  private authenticated: Promise<unknown> | undefined;

  constructor(deps: DynamicOperatorFactoryDeps) {
    this.deps = deps;
  }

  /** The operator address, for logging and `/v1/health`. */
  get operatorAddress(): Address {
    return this.deps.walletMetadata.accountAddress;
  }

  async for(_reserve: Address): Promise<ReserveSigner | undefined> {
    this.authenticated ??= this.deps.client.authenticateApiToken(this.deps.authToken);
    try {
      await this.authenticated;
    } catch (error: unknown) {
      // Let the next call retry rather than caching a failure forever: a
      // transient outage at Dynamic should not disable yield until a restart.
      this.authenticated = undefined;
      throw error;
    }

    return new DynamicServerWalletSigner({
      address: this.deps.walletMetadata.accountAddress,
      chain: base,
      rpcUrl: this.deps.rpcUrl,
      publicClient: this.deps.publicClient,
      client: this.deps.client,
      walletMetadata: this.deps.walletMetadata,
      keyShares: this.deps.keyShares,
    });
  }
}
