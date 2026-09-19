import {
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { isSkip, planDeposit, skip, type Skip, type YieldTrigger } from "@staq/core";
import { readPosition, vaultFor } from "@staq/morpho";
import {
  evaluatePolicy,
  PolicyEnforcingSigner,
  type OperatorPolicy,
  type ReserveSigner,
} from "@staq/reserve";
import {
  computeActivationRef,
  NATIVE_TOKEN,
  staqHubAbi,
  type BaseAdapter,
} from "@staq/chains";
import type { Repos } from "../db/repos.ts";

/**
 * Reserve operations.
 *
 * Split by who is allowed to do what, which is decided by the contract:
 *
 *  - **Yield** is signed here, by the operator, and can only ever call
 *    `investInVault` or `redeemFromVault` on the user's own reserve.
 *  - **Claims are not signed here at all.** Only `owner()` can withdraw, so the
 *    backend prepares calldata and the user's own wallet executes it. That is
 *    why a compromise of this service cannot take anyone's savings: it holds no
 *    key that the reserve would obey for a withdrawal.
 */

/** Just enough ERC-20 to grant the hub a one-unit allowance for activation. */
const erc20ApproveAbi = [
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

export const reserveAbi = [
  {
    type: "function",
    name: "investInVault",
    stateMutability: "nonpayable",
    inputs: [
      { name: "vault", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "redeemFromVault",
    stateMutability: "nonpayable",
    inputs: [
      { name: "vault", type: "address" },
      { name: "shares", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "redeemAndClaim",
    stateMutability: "nonpayable",
    inputs: [
      { name: "vault", type: "address" },
      { name: "token", type: "address" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "claim",
    stateMutability: "nonpayable",
    inputs: [
      { name: "token", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

export interface SignerFactory {
  /** The operator signer, or undefined if this deployment cannot sign. */
  for(reserve: Address): Promise<ReserveSigner | undefined>;
}

/** A deployment with no operator credentials. Reads work; nothing is signed. */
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
  /** The hub's own floor, so activation can predict whether it would revert. */
  readonly minGasBufferWei: bigint;
  readonly yieldTrigger: YieldTrigger;
}

/**
 * One transaction the user's own wallet must send.
 *
 * Every step targets an address the skill pins: the hub, or a supported token.
 * The agent is expected to check that before submitting, the same way it
 * checks a save destination.
 */
export interface CallStep {
  readonly to: Address;
  readonly data: Hex;
  readonly value: string;
  readonly description: string;
}

export interface ClaimInstruction {
  /** The user's own reserve. The agent should already know this address. */
  readonly to: Address;
  readonly data: Hex;
  readonly value: "0";
  readonly description: string;
}

export class ReserveService {
  private readonly deps: ReserveServiceDeps;

  constructor(deps: ReserveServiceDeps) {
    this.deps = deps;
  }

  /**
   * Move idle savings into the pinned vault.
   *
   * The amount is read from the reserve's balance on chain, never taken from a
   * request: a caller does not get to say how much is idle, so it cannot ask
   * for more than there is.
   */
  /**
   * Refuse to act on a reserve whose contract does not exist yet.
   *
   * The address exists before the contract does: it is a CREATE2 prediction,
   * and the clone is only deployed inside `StaqHub._prepare`, which nothing
   * but `allocate` and `allocateNative` reach. Saving is a plain transfer, so
   * a reserve funded only by saves holds real tokens at an address with no
   * code.
   *
   * This is the difference between a refusal and a lie. A call to an address
   * with no code SUCCEEDS and does nothing, so without this check the service
   * hands back a claim the agent broadcasts: the transaction is mined, gas is
   * spent, no funds move, and the user is told they withdrew their savings.
   * The same holds for a vault deposit, which would report success having
   * moved nothing. Verified against the live contract: eth_call of `claim` on
   * an undeployed reserve holding 200000 USDC returned `0x`.
   */
  private async requireDeployed(reserve: Address): Promise<Skip | undefined> {
    const code = await this.deps.adapter.client.getCode({ address: reserve });
    if (code !== undefined && code !== "0x") return undefined;

    return skip(
      "not_deployed",
      "this reserve holds funds but its contract is not deployed yet, so a " +
        "call to it would do nothing. It is created by the first allocate() " +
        "call from the owner's wallet."
    );
  }

  /**
   * The calls that deploy a user's reserve.
   *
   * Saving is a plain ERC-20 transfer, which moves tokens to the reserve
   * address without deploying anything: the clone is created only inside
   * `StaqHub._prepare`, reached from `allocate` and `allocateNative` alone. So
   * a reserve can hold real money at an address with no contract, and every
   * call to it silently does nothing. This is how a user gets out of that
   * state, and there is no way to do it on their behalf: `_prepare` derives
   * the reserve from `msg.sender`, so only the owner can deploy their own.
   *
   * Two shapes, because the cheap one is not always available:
   *
   *   - `allocateNative` is a single call and needs no approval, but the hub
   *     requires the caller to still hold `minGasBuffer` afterwards, so that
   *     saving ETH can never leave someone unable to pay for a transaction.
   *   - otherwise, `approve` then `allocate` for one base unit of the token,
   *     which has no balance floor at all.
   *
   * Neither can be redirected. The hub sends to `reserveOf(msg.sender)`, so
   * the destination is not in the calldata.
   */
  async prepareActivation(input: {
    wallet: Address;
    token: Address;
  }): Promise<{ reserve: Address; steps: readonly CallStep[] } | Skip> {
    const hub = this.deps.adapter.hub;
    if (!hub) return skip("invalid_request", "no hub configured");

    const reserve = await this.deps.repos.findReserve(input.wallet);
    if (!reserve) return skip("no_rule", "no reserve registered");

    const code = await this.deps.adapter.client.getCode({
      address: reserve.reserveAddress,
    });
    if (code !== undefined && code !== "0x") {
      return skip("dust", "this reserve is already deployed; nothing to activate");
    }

    const ref = computeActivationRef(this.deps.adapter.chainId, input.wallet);
    const balances = await this.deps.adapter.balances(input.wallet);
    const native = balances.get(NATIVE_TOKEN) ?? 0n;

    // Enough to satisfy the hub's floor after sending a wei and paying gas.
    // The slack is deliberate: a caller who squeaks past the check here and
    // fails it on chain has spent gas to learn nothing.
    const nativeHeadroom = this.deps.minGasBufferWei + 100_000_000_000_000n; // + 0.0001 ETH

    if (native >= nativeHeadroom) {
      return {
        reserve: reserve.reserveAddress,
        steps: [
          {
            to: hub,
            data: encodeFunctionData({
              abi: staqHubAbi,
              functionName: "allocateNative",
              args: [ref],
            }),
            value: "1",
            description: "deploy your reserve by saving one wei into it",
          },
        ],
      };
    }

    return {
      reserve: reserve.reserveAddress,
      steps: [
        {
          to: input.token,
          data: encodeFunctionData({
            abi: erc20ApproveAbi,
            functionName: "approve",
            args: [hub, 1n],
          }),
          value: "0",
          description: "allow STAQ to move one base unit of this token, and no more",
        },
        {
          to: hub,
          data: encodeFunctionData({
            abi: staqHubAbi,
            functionName: "allocate",
            args: [input.token, 1n, ref],
          }),
          value: "0",
          description: "deploy your reserve by saving one base unit into it",
        },
      ],
    };
  }

  async depositIdle(input: {
    wallet: Address;
    token: Address;
    userRequested?: boolean;
  }): Promise<{ txHash: Hash; summary: string } | Skip> {
    const reserve = await this.deps.repos.findReserve(input.wallet);
    if (!reserve) return skip("no_rule", "no reserve registered");

    const undeployed = await this.requireDeployed(reserve.reserveAddress);
    if (undeployed) return undeployed;

    const vault = vaultFor(input.token);
    if (isSkip(vault)) return vault;

    const balances = await this.deps.adapter.balances(reserve.reserveAddress);
    const idle = balances.get(input.token) ?? 0n;

    const oracle = this.deps.adapter.oracleAt(nowSeconds());
    const idleUsd = await oracle.usdValueOf(input.token, idle);
    if (isSkip(idleUsd)) return idleUsd;

    const plan = planDeposit(
      this.deps.yieldTrigger,
      { idle, idleUsdMicros: idleUsd },
      input.userRequested ?? false
    );
    if (isSkip(plan)) return plan;

    const signer = await this.deps.signers.for(reserve.reserveAddress);
    if (!signer) return skip("disabled", "this deployment cannot sign reserve transactions");

    const policy: OperatorPolicy = {
      reserve: reserve.reserveAddress,
      allowedVaults: [vault.address],
      maxPerTx: plan.amount,
      maxPerDayUsdMicros: this.deps.maxPerDayUsdMicros,
    };

    const enforcing = new PolicyEnforcingSigner({
      inner: signer,
      policy,
      evaluate: evaluatePolicy,
      log: {
        claim: async (actionId) =>
          this.deps.repos.claimAction({
            actionId,
            wallet: input.wallet,
            reserveAddress: reserve.reserveAddress,
            kind: "deposit",
            token: input.token,
            amount: plan.amount,
            valueUsdMicros: idleUsd,
          }),
        complete: async (actionId, txHash) => this.deps.repos.completeAction(actionId, txHash),
        spentTodayUsdMicros: async (address) => this.deps.repos.spentTodayUsdMicros(address),
      },
    });

    const actionId = deriveActionId({
      reserve: reserve.reserveAddress,
      kind: "deposit",
      token: input.token,
      amount: plan.amount,
    });

    return enforcing.send(
      actionId,
      {
        to: reserve.reserveAddress,
        data: encodeFunctionData({
          abi: reserveAbi,
          functionName: "investInVault",
          args: [vault.address, plan.amount],
        }),
        value: 0n,
      },
      idleUsd
    );
  }

  /**
   * Prepare a claim for the user's own wallet to execute.
   *
   * Deliberately returns calldata rather than a transaction hash. Only the
   * reserve's owner can withdraw, so this service could not execute it even if
   * it wanted to, and the agent signing with the user's wallet is the whole
   * point. The destination is not in the calldata at all: the contract pays
   * `owner()`, so there is nothing here to redirect.
   */
  async prepareClaim(input: {
    wallet: Address;
    token: Address;
  }): Promise<ClaimInstruction | Skip> {
    const reserve = await this.deps.repos.findReserve(input.wallet);
    if (!reserve) return skip("no_rule", "no reserve registered");

    const undeployed = await this.requireDeployed(reserve.reserveAddress);
    if (undeployed) return undeployed;

    const vault = vaultFor(input.token);

    // With a vault configured, redeem and withdraw in one call so the user does
    // not have to know, or care, that their savings were earning.
    if (!isSkip(vault)) {
      const position = await readPosition(
        this.deps.adapter.client,
        vault.address,
        reserve.reserveAddress
      );

      if (!isSkip(position) && position.shares > 0n) {
        return {
          to: reserve.reserveAddress,
          data: encodeFunctionData({
            abi: reserveAbi,
            functionName: "redeemAndClaim",
            args: [vault.address, input.token],
          }),
          value: "0",
          description: "redeem from the vault and withdraw everything to your wallet",
        };
      }
    }

    const balances = await this.deps.adapter.balances(reserve.reserveAddress);
    const idle = balances.get(input.token) ?? 0n;
    if (idle <= 0n) return skip("dust", "nothing to claim");

    return {
      to: reserve.reserveAddress,
      data: encodeFunctionData({
        abi: reserveAbi,
        functionName: "claim",
        args: [input.token, idle],
      }),
      value: "0",
      description: "withdraw your savings to your wallet",
    };
  }
}

/** Integer seconds. `Date.now()` is milliseconds, and dividing as bigint keeps it exact. */
function nowSeconds(): bigint {
  return BigInt(Date.now()) / 1_000n;
}

/**
 * A deterministic id for a reserve action.
 *
 * Deterministic so a retried request lands on the same row and is refused
 * instead of signing twice. It includes the hour, so the same action can
 * legitimately happen again tomorrow but not twice in a retry loop.
 */
export function deriveActionId(input: {
  reserve: Address;
  kind: string;
  token: Address;
  amount: bigint;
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
        { type: "string" },
      ],
      [input.reserve, input.kind, input.token, input.amount, hour]
    )
  );
}
