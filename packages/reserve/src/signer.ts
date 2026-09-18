import type { Address, Hash, Hex } from "viem";
import type { ReservePolicy, TransactionRequest } from "./policy.ts";

/**
 * A reserve signer.
 *
 * Deliberately one small interface with two implementations, because the
 * question "who holds the key" is still open and should not be answered by a
 * rewrite:
 *
 *  - `DynamicServerWalletSigner`: STAQ's backend holds the external key share.
 *    Custodial. Fast to build, and the blast radius of a backend compromise is
 *    every reserve, which is why the policy layer exists and why key material
 *    belongs in a KMS rather than an env var.
 *
 *  - `DelegatedWalletSigner`: the user owns a Dynamic embedded wallet and
 *    grants a scoped delegation. Non-custodial. STAQ can act only within the
 *    delegation, and the user can revoke it.
 *
 * Everything above this interface is identical either way.
 */
export interface ReserveSigner {
  /** The reserve address this signer acts for. */
  readonly address: Address;
  /** How this signer holds authority, for `/v1/health` and the audit trail. */
  readonly custodyModel: "server_wallet" | "delegated";
  /**
   * Sign and broadcast. Implementations must not be called directly by route
   * code: wrap them in `PolicyEnforcingSigner` so nothing is signed unchecked.
   */
  sendTransaction(request: TransactionRequest): Promise<Hash>;
}

export interface KeyShareStore {
  /**
   * Fetch the sensitive key material for a reserve.
   *
   * This exists as an interface so the material can live in KMS, Secret
   * Manager, or an HSM. An implementation that reads it from an environment
   * variable is acceptable only for local development, and says so.
   */
  get(reserve: Address): Promise<{ externalServerKeyShares: unknown; password?: string }>;
}

export interface ActionLog {
  /**
   * Record that an action was attempted, keyed by a deterministic action id.
   * Returns false if this action has already been signed, which is how a
   * double-fire is stopped before a second signature exists.
   */
  claim(actionId: Hex): Promise<boolean>;
  complete(actionId: Hex, txHash: Hash): Promise<void>;
  /** Total USD micros signed for this reserve in the trailing 24 hours. */
  spentTodayUsdMicros(reserve: Address): Promise<bigint>;
}

export class PolicyViolation extends Error {
  readonly violation: string;

  constructor(violation: string) {
    super(`policy: ${violation}`);
    this.name = "PolicyViolation";
    this.violation = violation;
  }
}

export class DuplicateAction extends Error {
  readonly actionId: Hex;

  constructor(actionId: Hex) {
    super("action already signed");
    this.name = "DuplicateAction";
    this.actionId = actionId;
  }
}

export interface PolicyEnforcingSignerDeps {
  readonly inner: ReserveSigner;
  readonly policy: ReservePolicy;
  readonly log: ActionLog;
  readonly evaluate: (
    request: TransactionRequest,
    policy: ReservePolicy
  ) => { allowed: true; summary: string } | { allowed: false; violation: string };
}

/**
 * The only signer route code is allowed to hold.
 *
 * Three gates, in this order, before any signature exists:
 *   1. the action id has not been used (idempotency at the point of signing,
 *      not in a database row somewhere the second attempt can skip);
 *   2. the transaction passes the allowlist policy, arguments included;
 *   3. the day's cap has room.
 */
export class PolicyEnforcingSigner {
  private readonly deps: PolicyEnforcingSignerDeps;

  constructor(deps: PolicyEnforcingSignerDeps) {
    this.deps = deps;
  }

  get address(): Address {
    return this.deps.inner.address;
  }

  get custodyModel(): "server_wallet" | "delegated" {
    return this.deps.inner.custodyModel;
  }

  async send(
    actionId: Hex,
    request: TransactionRequest,
    valueUsdMicros: bigint
  ): Promise<{ txHash: Hash; summary: string }> {
    const verdict = this.deps.evaluate(request, this.deps.policy);
    if (!verdict.allowed) throw new PolicyViolation(verdict.violation);

    const spent = await this.deps.log.spentTodayUsdMicros(this.deps.policy.reserve);
    if (spent + valueUsdMicros > this.deps.policy.maxPerDayUsdMicros) {
      throw new PolicyViolation("daily cap exceeded");
    }

    const fresh = await this.deps.log.claim(actionId);
    if (!fresh) throw new DuplicateAction(actionId);

    const txHash = await this.deps.inner.sendTransaction(request);
    await this.deps.log.complete(actionId, txHash);

    return { txHash, summary: verdict.summary };
  }
}
