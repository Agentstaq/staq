import {
  createWalletClient,
  http,
  type Address,
  type Chain,
  type Hash,
  type PublicClient,
} from "viem";
import type { KeyShareStore, ReserveSigner } from "./signer.ts";
import type { TransactionRequest } from "./policy.ts";

/**
 * Dynamic server wallet signer.
 *
 * Holds the operator wallet: the address authorised by `StaqReserve` to move
 * funds between a reserve and an allowlisted vault. Dynamic's docs are explicit
 * that with server wallets "your backend holds all key material", so treat this
 * key as compromisable and keep it in a KMS rather than an env var.
 *
 * What that compromise buys an attacker is deliberately small. The operator is
 * not an owner: it cannot call `claim`, cannot name a recipient, and cannot
 * reach a vault outside the on-chain registry. Worst case it moves a user's
 * savings into a yield vault in that user's own name.
 */
export interface DynamicWalletClient {
  signTransaction(input: {
    walletMetadata: unknown;
    externalServerKeyShares?: unknown;
    transaction: unknown;
    password?: string;
  }): Promise<`0x${string}`>;
}

export interface DynamicServerWalletSignerDeps {
  readonly address: Address;
  readonly chain: Chain;
  readonly rpcUrl: string;
  readonly publicClient: PublicClient;
  readonly client: DynamicWalletClient;
  readonly walletMetadata: unknown;
  readonly keyShares: KeyShareStore;
}

export class DynamicServerWalletSigner implements ReserveSigner {
  readonly custodyModel = "server_wallet" as const;

  private readonly deps: DynamicServerWalletSignerDeps;

  constructor(deps: DynamicServerWalletSignerDeps) {
    this.deps = deps;
  }

  get address(): Address {
    return this.deps.address;
  }

  async sendTransaction(request: TransactionRequest): Promise<Hash> {
    // Gas and nonce are resolved here rather than taken from the caller, so a
    // request cannot smuggle in a replacement nonce to cancel or front-run.
    const [nonce, fees, gas] = await Promise.all([
      this.deps.publicClient.getTransactionCount({ address: this.address, blockTag: "pending" }),
      this.deps.publicClient.estimateFeesPerGas(),
      this.deps.publicClient.estimateGas({
        account: this.address,
        to: request.to,
        data: request.data,
        value: request.value,
      }),
    ]);

    const { externalServerKeyShares, password } = await this.deps.keyShares.get(this.address);

    const serialized = await this.deps.client.signTransaction({
      walletMetadata: this.deps.walletMetadata,
      externalServerKeyShares,
      ...(password === undefined ? {} : { password }),
      // A viem `TransactionSerializable`, which is what Dynamic signs. It
      // carries `chainId`, not an `account` or a `chain` object: the signing
      // account is the wallet being signed with, and a transaction with no
      // chain id would be replayable on any other chain.
      transaction: {
        type: "eip1559",
        chainId: this.deps.chain.id,
        to: request.to,
        data: request.data,
        value: request.value,
        nonce,
        gas,
        maxFeePerGas: fees.maxFeePerGas,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      },
    });

    const walletClient = createWalletClient({
      chain: this.deps.chain,
      transport: http(this.deps.rpcUrl),
    });

    return walletClient.sendRawTransaction({ serializedTransaction: serialized });
  }
}

/**
 * Delegated signer: the user owns the wallet, STAQ holds a scoped delegation.
 *
 * This is the shape to prefer. The delegation is created by the user in the
 * frontend through Dynamic, and it can be revoked by them without STAQ's
 * cooperation, which is the property a server wallet cannot offer.
 *
 * The delegated client is injected rather than constructed here so this module
 * stays free of SDK version assumptions until the delegation flow is proven in
 * the POC.
 */
export interface DelegatedWalletClient {
  delegatedSignTransaction(input: {
    walletId: string;
    transaction: unknown;
  }): Promise<`0x${string}`>;
}

export interface DelegatedWalletSignerDeps {
  readonly address: Address;
  readonly walletId: string;
  readonly chain: Chain;
  readonly rpcUrl: string;
  readonly publicClient: PublicClient;
  readonly client: DelegatedWalletClient;
}

export class DelegatedWalletSigner implements ReserveSigner {
  readonly custodyModel = "delegated" as const;

  private readonly deps: DelegatedWalletSignerDeps;

  constructor(deps: DelegatedWalletSignerDeps) {
    this.deps = deps;
  }

  get address(): Address {
    return this.deps.address;
  }

  async sendTransaction(request: TransactionRequest): Promise<Hash> {
    const [nonce, fees, gas] = await Promise.all([
      this.deps.publicClient.getTransactionCount({ address: this.address, blockTag: "pending" }),
      this.deps.publicClient.estimateFeesPerGas(),
      this.deps.publicClient.estimateGas({
        account: this.address,
        to: request.to,
        data: request.data,
        value: request.value,
      }),
    ]);

    const serialized = await this.deps.client.delegatedSignTransaction({
      walletId: this.deps.walletId,
      // A viem `TransactionSerializable`, which is what Dynamic signs. It
      // carries `chainId`, not an `account` or a `chain` object: the signing
      // account is the wallet being signed with, and a transaction with no
      // chain id would be replayable on any other chain.
      transaction: {
        type: "eip1559",
        chainId: this.deps.chain.id,
        to: request.to,
        data: request.data,
        value: request.value,
        nonce,
        gas,
        maxFeePerGas: fees.maxFeePerGas,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      },
    });

    const walletClient = createWalletClient({
      chain: this.deps.chain,
      transport: http(this.deps.rpcUrl),
    });

    return walletClient.sendRawTransaction({ serializedTransaction: serialized });
  }
}
