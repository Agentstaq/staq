/**
 * STAQ API client for the agent side.
 *
 * Everything the agent acts on is validated here before it becomes a number or
 * an address. A response field is untrusted input like any other: the API is
 * ours, but "ours" is not a security property.
 */

export type Hex = `0x${string}`;

export interface QuoteSkip {
  decision: "skip";
  ref: Hex;
  reason: string;
  detail?: string;
}

export interface QuoteAllocate {
  decision: "allocate";
  ref: Hex;
  token: Hex;
  /** Token base units, as a decimal string. Parse with BigInt, never Number. */
  amount: string;
  to: Hex;
  txType: "buy" | "sell" | "send";
  allocUsdMicros: string;
}

export type Quote = QuoteSkip | QuoteAllocate;

const ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const HASH = /^0x[a-fA-F0-9]{64}$/;
const DIGITS = /^\d+$/;

export class StaqApiError extends Error {}

function assertAddress(value: unknown, field: string): Hex {
  if (typeof value !== "string" || !ADDRESS.test(value)) {
    throw new StaqApiError(`${field} is not an address`);
  }
  return value as Hex;
}

function assertAmount(value: unknown, field: string): string {
  // A decimal string, kept as a string all the way to the transfer call.
  // Converting it to a Number here would silently round a large wei amount.
  if (typeof value !== "string" || !DIGITS.test(value)) {
    throw new StaqApiError(`${field} is not an amount`);
  }
  return value;
}

export class StaqApi {
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  private async request(path: string, init?: RequestInit): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...init?.headers },
    });

    if (!response.ok) {
      throw new StaqApiError(`${init?.method ?? "GET"} ${path} returned ${response.status}`);
    }

    return response.json();
  }

  /**
   * Ask what to save for a transaction that just succeeded.
   *
   * `intent` is passed only when the user actually said what they were doing.
   * Guessing here would feed the agent's assumption back into the rule.
   */
  async quote(input: {
    chainId: number;
    txHash: string;
    wallet: string;
    intent?: "buy" | "sell" | "send";
  }): Promise<Quote> {
    if (!HASH.test(input.txHash)) throw new StaqApiError("txHash is not a transaction hash");

    const body = await this.request("/v1/quotes", {
      method: "POST",
      body: JSON.stringify(input),
    });

    const raw = body as Record<string, unknown>;

    if (raw.decision === "skip") {
      return {
        decision: "skip",
        ref: (raw.ref as Hex) ?? "0x",
        reason: String(raw.reason ?? "unknown"),
        ...(raw.detail === undefined ? {} : { detail: String(raw.detail) }),
      };
    }

    if (raw.decision !== "allocate") throw new StaqApiError("unrecognised quote decision");

    return {
      decision: "allocate",
      ref: raw.ref as Hex,
      token: assertAddress(raw.token, "token"),
      amount: assertAmount(raw.amount, "amount"),
      to: assertAddress(raw.to, "to"),
      txType: raw.txType as "buy" | "sell" | "send",
      allocUsdMicros: assertAmount(raw.allocUsdMicros, "allocUsdMicros"),
    };
  }

  async nonce(wallet: string): Promise<{ nonce: string; template: string }> {
    const body = (await this.request("/v1/auth/nonce", {
      method: "POST",
      body: JSON.stringify({ wallet }),
    })) as Record<string, unknown>;

    return { nonce: String(body.nonce), template: String(body.template) };
  }

  async putRule(wallet: string, message: string, signature: string): Promise<unknown> {
    return this.request(`/v1/wallets/${wallet}/rule`, {
      method: "PUT",
      body: JSON.stringify({ message, signature }),
    });
  }

  async summary(wallet: string): Promise<unknown> {
    return this.request(`/v1/wallets/${wallet}/summary`);
  }

  async claim(wallet: string, token: string, message: string, signature: string): Promise<unknown> {
    return this.request(`/v1/wallets/${wallet}/claim`, {
      method: "POST",
      body: JSON.stringify({ token, message, signature }),
    });
  }

  async depositYield(
    wallet: string,
    token: string,
    message: string,
    signature: string
  ): Promise<unknown> {
    return this.request(`/v1/wallets/${wallet}/yield`, {
      method: "POST",
      body: JSON.stringify({ token, message, signature }),
    });
  }
}
