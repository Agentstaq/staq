import { StaqApi } from "./staqApi.ts";

/**
 * Enable STAQ, or change the rule.
 *
 * Note what this file does not do: it does not create a wallet, does not hold a
 * Dynamic credential, and does not talk to Dynamic at all. Provisioning belongs
 * to the backend. If a skill script could read the signing credential, the
 * skill would itself be a signer, and every agent running it would be one too.
 *
 * All this does is get a challenge, have the user's own wallet sign a
 * human-readable rule, and submit it.
 */

export type TxType = "buy" | "sell" | "send";

export interface EnableInput {
  readonly apiUrl: string;
  readonly wallet: string;
  /** Exactly one of these, matching what the user asked for. */
  readonly rateBps?: bigint;
  readonly fixedUsdMicros?: bigint;
  readonly types: readonly TxType[];
  readonly enabled: boolean;
  /** The agent's wallet signing function: personal_sign over the message. */
  readonly signMessage: (message: string) => Promise<string>;
  /**
   * Set only after the user has confirmed a rate above 25% a second time.
   * The skill asks; this flag records that they answered.
   */
  readonly highRateConfirmed?: boolean;
}

export interface EnableResult {
  readonly version: number;
  /** Record this. Every later save is checked against it. */
  readonly reserve: string | null;
  readonly summary: string;
}

const CONFIRMATION_THRESHOLD_BPS = 2_500n; // 25%

export async function enableStaq(input: EnableInput): Promise<EnableResult> {
  if ((input.rateBps === undefined) === (input.fixedUsdMicros === undefined)) {
    throw new Error("Provide either a percentage or a fixed amount, not both");
  }

  if (input.types.length === 0) throw new Error("Pick at least one transaction type");

  if (
    input.rateBps !== undefined &&
    input.rateBps > CONFIRMATION_THRESHOLD_BPS &&
    !input.highRateConfirmed
  ) {
    // A rate this high is unusual enough that a misheard "fifty" instead of
    // "fifteen" would cost the user real money on every trade.
    throw new Error("Rates above 25% need a second explicit confirmation from the user");
  }

  const api = new StaqApi(input.apiUrl);
  const { nonce } = await api.nonce(input.wallet);

  const message = formatRuleMessage({ ...input, nonce, issuedAt: new Date() });
  const signature = await input.signMessage(message);

  const result = (await api.putRule(input.wallet, message, signature)) as {
    version: number;
    reserve: string | null;
  };

  return {
    version: result.version,
    reserve: result.reserve,
    summary: describe(input),
  };
}

/**
 * The exact message format the API parses.
 *
 * Built here rather than taken from the API's template so that what the user
 * sees in their wallet is assembled from the values this function was given.
 */
function formatRuleMessage(
  input: EnableInput & { nonce: string; issuedAt: Date }
): string {
  return [
    "STAQ rule update v1",
    `Wallet: ${input.wallet}`,
    "Chain: 8453",
    `Enabled: ${input.enabled}`,
    `Mode: ${input.rateBps === undefined ? "fixed" : "percent"}`,
    input.rateBps === undefined
      ? `Amount: ${input.fixedUsdMicros} usd-micros`
      : `Rate: ${input.rateBps} bps`,
    `Types: ${input.types.join(",")}`,
    `Nonce: ${input.nonce}`,
    `Issued: ${input.issuedAt.toISOString()}`,
  ].join("\n");
}

/** Plain language for the confirmation prompt, before anything is signed. */
export function describe(input: {
  rateBps?: bigint;
  fixedUsdMicros?: bigint;
  types: readonly TxType[];
  enabled: boolean;
}): string {
  if (!input.enabled) return "STAQ is paused. Your savings and yield are untouched.";

  const amount =
    input.rateBps === undefined
      ? `$${formatUsd(input.fixedUsdMicros ?? 0n)}`
      : `${formatPercent(input.rateBps)}`;

  return `Save ${amount} of every ${input.types.join(", ")}.`;
}

function formatUsd(usdMicros: bigint): string {
  const dollars = usdMicros / 1_000_000n;
  const cents = (usdMicros % 1_000_000n) / 10_000n;
  return `${dollars}.${cents.toString().padStart(2, "0")}`;
}

function formatPercent(bps: bigint): string {
  const whole = bps / 100n;
  const fraction = bps % 100n;
  return fraction === 0n ? `${whole}%` : `${whole}.${fraction.toString().padStart(2, "0")}%`;
}
