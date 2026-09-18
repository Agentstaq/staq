import { skip, type Skip } from "./result.ts";
import type { TokenBaseUnits, UsdMicros } from "./money.ts";

/**
 * When idle reserve funds should be put to work in a Morpho vault.
 *
 * Kept pure and separate from the Morpho client so the decision is testable
 * without a chain, and so the vault can never be chosen here: this module says
 * *whether* and *how much*, the pinned allowlist says *where*.
 */

export type YieldTrigger =
  /** Deposit as soon as anything lands. Most automated, most gas. */
  | { kind: "every_allocation" }
  /** Deposit once idle balance crosses a floor. Fewer, larger deposits. */
  | { kind: "threshold"; minIdleUsdMicros: UsdMicros }
  /** Never automatic; the user asks for it explicitly. */
  | { kind: "manual" };

export const DEFAULT_YIELD_TRIGGER: YieldTrigger = {
  kind: "threshold",
  minIdleUsdMicros: 25_000_000n, // $25
};

export interface IdlePosition {
  /** Idle (un-deposited) balance sitting in the reserve, in base units. */
  readonly idle: TokenBaseUnits;
  /** The same balance valued in USD micros. */
  readonly idleUsdMicros: UsdMicros;
}

export interface DepositPlan {
  readonly kind: "deposit";
  readonly amount: TokenBaseUnits;
}

/**
 * Decide whether to move idle reserve funds into the vault.
 *
 * A manual trigger still returns a plan when the user explicitly asked, which
 * is what `userRequested` expresses: the trigger governs automation, not the
 * user's own instruction.
 */
export function planDeposit(
  trigger: YieldTrigger,
  position: IdlePosition,
  userRequested = false
): DepositPlan | Skip {
  if (position.idle <= 0n) return skip("dust", "nothing idle to deposit");

  if (userRequested) return { kind: "deposit", amount: position.idle };

  switch (trigger.kind) {
    case "every_allocation":
      return { kind: "deposit", amount: position.idle };

    case "threshold":
      return position.idleUsdMicros >= trigger.minIdleUsdMicros
        ? { kind: "deposit", amount: position.idle }
        : skip("dust", "below yield threshold");

    case "manual":
      return skip("disabled", "yield deposits are manual");
  }
}

/**
 * How much to redeem to satisfy a claim.
 *
 * Idle funds are spent first so a small claim does not need to touch the vault
 * at all; only the shortfall is redeemed.
 */
export function planRedemption(
  requested: TokenBaseUnits,
  idle: TokenBaseUnits
): { fromIdle: TokenBaseUnits; fromVault: TokenBaseUnits } {
  const fromIdle = requested <= idle ? requested : idle;
  return { fromIdle, fromVault: requested - fromIdle };
}
