import { encodeAbiParameters, encodeFunctionData, erc20Abi, keccak256, type Address, type Hash, type Hex } from "viem";
import { isSkip, planDeposit, skip, type Skip, type YieldTrigger } from "@staq/core";
import {
  buildDepositCalls,
  buildRedeemCall,
  readPosition,
  vaultFor,
  type VaultSpec,
} from "@staq/morpho";
import {
  evaluatePolicy,
  PolicyEnforcingSigner,
  type ReservePolicy,
  type ReserveSigner,
  type TransactionRequest,
} from "@staq/reserve";
import type { BaseAdapter } from "@staq/chains";
import type { Repos } from "../db/repos.ts";

/**
 * Reserve operations: putting idle savings to work, and giving them back.
 *
 * Every transaction this service produces goes through `PolicyEnforcingSigner`,
 * so the vault address and every recipient argument are re-checked immediately
 * before signing, independently of whatever this file computed.
 */

export interface SignerFactory {
  /** A signer for this reserve, or undefined if this deployment cannot sign. */
  for(wallet: Address, reserve: Address): Promise<ReserveSigner | undefined>;
}

/** A deployment with no Dynamic credentials. Reads work; nothing can be signed. */
export class ReadOnlySignerFactory implements SignerFactory {
  async for(): Promise<undefined> {
    return undefined;
  }
}

export interface ReserveServiceDeps {
  readonly adapter: BaseAdapter;
  readonly repos: Repos;
  readonly signers: SignerFactory;
  readonly maxPerTxUsdMicros: bigint;
  readonly maxPerDayUsdMicros: bigint;
  readonly yieldTrigger: YieldTrigger;
}

export interface ActionResult {
  readonly txHashes: Hash[];
  readonly summaries: string[];
}

export class ReserveService {
  private readonly deps: ReserveServiceDeps;

  constructor(deps: ReserveServiceDeps) {
    this.deps = deps;
  }

  /**
   * Move idle reserve funds into the pinned vault for that asset.
   *
   * The amount comes from the reserve's own balance read from chain, never from
   * the request: a caller cannot ask for more than is idle, because it does not
   * get to say how much is idle.
   */
  async depositIdle(input: {
    wallet: Address;
    token: Address;
    userRequested?: boolean;
  }): Promise<ActionResult | Skip> {
    const reserve = await this.deps.repos.findReserve(input.wallet);
    if (!reserve) return skip("no_rule", "no reserve registered");

    const vault = vaultFor(input.token);
    if (isSkip(vault)) return vault;

    const balances = await this.deps.adapter.balances(reserve.reserveAddress);
    const idle = balances.get(input.token) ?? 0n;

    const oracle = this.deps.adapter.oracleAt(BigInt(Math.floor(Date.now() / 1_000)));
    const idleUsd = await oracle.usdValueOf(input.token, idle);
    if (isSkip(idleUsd)) return idleUsd;

    const plan = planDeposit(
      this.deps.yieldTrigger,
      { idle, idleUsdMicros: idleUsd },
      input.userRequested ?? false
    );
    if (isSkip(plan)) return plan;

    const calls = buildDepositCalls(vault, reserve.reserveAddress, plan.amount);
    if (isSkip(calls)) return calls;

    return this.execute({
      wallet: input.wallet,
      reserve: reserve.reserveAddress,
      vault,
      kind: "deposit",
      token: input.token,
      amount: plan.amount,
      valueUsdMicros: idleUsd,
      requests: calls.map((call) => ({ to: call.to, data: call.data, value: call.value })),
    });
  }

  /**
   * Return the user's savings to the wallet they registered.
   *
   * Two steps, deliberately separate: redeem from the vault back into the
   * reserve, then transfer from the reserve to the registered wallet. The
   * recipient is never a parameter of this method, so no request and no
   * compromised caller can choose it.
   */
  async claim(input: { wallet: Address; token: Address }): Promise<ActionResult | Skip> {
    const reserve = await this.deps.repos.findReserve(input.wallet);
    if (!reserve) return skip("no_rule", "no reserve registered");

    const vault = vaultFor(input.token);
    const requests: TransactionRequest[] = [];

    let redeemed = 0n;
    if (!isSkip(vault)) {
      const position = await readPosition(
        this.deps.adapter.client,
        vault.address,
        reserve.reserveAddress
      );
      if (!isSkip(position) && position.shares > 0n) {
        // Never promise more than the vault can currently pay out.
        if (position.liquidAssets < position.assets) {
          return skip("insufficient_balance", "vault liquidity is below the position");
        }

        const redeem = buildRedeemCall(vault, reserve.reserveAddress, position.shares);
        if (isSkip(redeem)) return redeem;
        requests.push({ to: redeem.to, data: redeem.data, value: redeem.value });
        redeemed = position.assets;
      }
    }

    const balances = await this.deps.adapter.balances(reserve.reserveAddress);
    const idle = balances.get(input.token) ?? 0n;
    const total = idle + redeemed;
    if (total <= 0n) return skip("dust", "nothing to claim");

    requests.push({
      to: input.token,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "transfer",
        // The registered wallet, from the registry, not from the request.
        args: [input.wallet, total],
      }),
      value: 0n,
    });

    const oracle = this.deps.adapter.oracleAt(BigInt(Math.floor(Date.now() / 1_000)));
    const valueUsd = await oracle.usdValueOf(input.token, total);

    return this.execute({
      wallet: input.wallet,
      reserve: reserve.reserveAddress,
      ...(isSkip(vault) ? {} : { vault }),
      kind: "claim",
      token: input.token,
      amount: total,
      valueUsdMicros: isSkip(valueUsd) ? 0n : valueUsd,
      requests,
    });
  }

  private async execute(input: {
    wallet: Address;
    reserve: Address;
    vault?: VaultSpec;
    kind: "deposit" | "redeem" | "claim";
    token: Address;
    amount: bigint;
    valueUsdMicros: bigint;
    requests: TransactionRequest[];
  }): Promise<ActionResult | Skip> {
    const inner = await this.deps.signers.for(input.wallet, input.reserve);
    if (!inner) return skip("disabled", "this deployment cannot sign reserve transactions");

    const policy: ReservePolicy = {
      reserve: input.reserve,
      // The claim recipient is the registered wallet and nothing else.
      claimRecipient: input.wallet,
      allowedTokens: [input.token],
      allowedVaults: input.vault ? [input.vault.address] : [],
      maxPerTx: input.amount,
      maxPerDayUsdMicros: this.deps.maxPerDayUsdMicros,
    };

    const signer = new PolicyEnforcingSigner({
      inner,
      policy,
      evaluate: evaluatePolicy,
      log: {
        claim: async (actionId) =>
          this.deps.repos.claimAction({
            actionId,
            wallet: input.wallet,
            reserveAddress: input.reserve,
            kind: input.kind,
            token: input.token,
            amount: input.amount,
            valueUsdMicros: input.valueUsdMicros,
          }),
        complete: async (actionId, txHash) => this.deps.repos.completeAction(actionId, txHash),
        spentTodayUsdMicros: async (reserve) => this.deps.repos.spentTodayUsdMicros(reserve),
      },
    });

    const txHashes: Hash[] = [];
    const summaries: string[] = [];

    for (const [index, request] of input.requests.entries()) {
      const actionId = deriveActionId({
        reserve: input.reserve,
        kind: input.kind,
        token: input.token,
        amount: input.amount,
        step: index,
      });

      // Only the value-moving step counts against the daily cap; the approval
      // that precedes it moves nothing.
      const stepValue = index === input.requests.length - 1 ? input.valueUsdMicros : 0n;

      const result = await signer.send(actionId, request, stepValue);
      txHashes.push(result.txHash);
      summaries.push(result.summary);
    }

    return { txHashes, summaries };
  }
}

/**
 * A deterministic id for a reserve action.
 *
 * Deterministic so that a retried request lands on the same row and is refused
 * rather than signed twice. It includes the hour, so an identical action really
 * can be repeated tomorrow, but not by a retry loop this minute.
 */
export function deriveActionId(input: {
  reserve: Address;
  kind: string;
  token: Address;
  amount: bigint;
  step: number;
  now?: Date;
}): Hex {
  const hour = (input.now ?? new Date()).toISOString().slice(0, 13); // YYYY-MM-DDTHH
  return keccak256(
    encodeAbiParameters(
      [
        { type: "address" },
        { type: "string" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint8" },
        { type: "string" },
      ],
      [input.reserve, input.kind, input.token, input.amount, input.step, hour]
    )
  );
}
