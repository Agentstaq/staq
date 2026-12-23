import type { Address, Hash, Hex } from "viem";
import { z } from "zod";
import { TX_TYPES, type Rule, type TxType, type UntrustedQuote } from "@staq/core";

const integer = z.string().regex(/^\d+$/);
const txHash = z.string().regex(/^0x[a-fA-F0-9]{64}$/);

const ruleSchema = z.object({
  version: z.number().int(),
  enabled: z.boolean(),
  mode: z.enum(["percent", "fixed"]),
  rateBps: integer.optional(),
  fixedUsdMicros: integer.optional(),
  types: z.array(z.enum(TX_TYPES)),
  split: z.object({ morphoBps: integer, stocksBps: integer }).optional(),
});

const walletSchema = z.object({ rule: ruleSchema.nullable() });

const allocationSchema = z.object({
  decision: z.literal("allocate"),
  ref: txHash,
  token: z.string(),
  amount: integer,
  to: z.string(),
  txType: z.string(),
  allocUsdMicros: integer,
  ruleVersion: z.union([z.string(), z.number()]).transform(String),
  stocks: z.object({ buy: z.looseObject({ amountIn: integer }).nullish() }).nullish(),
});

const skipSchema = z.object({ decision: z.literal("skip"), reason: z.string(), detail: z.string().nullish() });
const quoteSchema = z.discriminatedUnion("decision", [allocationSchema, skipSchema]);
const pendingSchema = z.object({ pending: z.array(allocationSchema.extend({ sourceTxHash: txHash })) });
const nonceSchema = z.object({ nonce: z.string().regex(/^[0-9a-f]{64}$/) });
const errorSchema = z.object({ error: z.string(), detail: z.string().optional() });

export interface StoredRule {
  readonly rule: Rule;
  readonly version: number;
}

export type Quote =
  | { readonly decision: "allocate"; readonly quote: UntrustedQuote; readonly ref: Hash }
  | { readonly decision: "skip"; readonly reason: string; readonly detail?: string };

export interface MissedSave {
  readonly tradeTx: Hash;
  readonly quote: UntrustedQuote;
  readonly ref: Hash;
}

export interface StaqApi {
  rule(wallet: Address): Promise<StoredRule | undefined>;
  quote(wallet: Address, tradeTx: Hash): Promise<Quote>;
  missed(wallet: Address, timeoutMs?: number): Promise<MissedSave[]>;
  nonce(wallet: Address): Promise<string>;
  setRule(wallet: Address, message: string, signature: Hex): Promise<void>;
  confirm(wallet: Address, tradeTx: Hash, saveTx: Hash): Promise<void>;
}

export class ApiRefusal extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string | undefined;

  constructor(status: number, code: string, detail?: string) {
    super(code);
    this.name = "ApiRefusal";
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

const DEFAULT_TIMEOUT_MS = 40_000;

export class HttpStaqApi implements StaqApi {
  private readonly baseUrl: string;
  private readonly callerHeaders: Readonly<Record<string, string>>;

  constructor(baseUrl: string, callerHeaders: Readonly<Record<string, string>> = {}) {
    this.baseUrl = baseUrl;
    this.callerHeaders = callerHeaders;
  }

  async rule(wallet: Address): Promise<StoredRule | undefined> {
    const { rule } = walletSchema.parse(await this.request("GET", `/v1/wallets/${wallet}`));
    return rule === null ? undefined : { rule: toRule(rule), version: rule.version };
  }

  async quote(wallet: Address, tradeTx: Hash): Promise<Quote> {
    const answer = quoteSchema.parse(
      await this.request("POST", "/v1/quotes", { chainId: 8453, txHash: tradeTx, wallet })
    );
    if (answer.decision === "allocate") return { decision: "allocate", quote: toQuote(answer), ref: answer.ref as Hash };
    return { decision: "skip", reason: answer.reason, ...(answer.detail ? { detail: answer.detail } : {}) };
  }

  async missed(wallet: Address, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<MissedSave[]> {
    const { pending } = pendingSchema.parse(
      await this.request("GET", `/v1/wallets/${wallet}/pending`, undefined, timeoutMs)
    );
    return pending.map((entry) => ({
      tradeTx: entry.sourceTxHash as Hash,
      quote: toQuote(entry),
      ref: entry.ref as Hash,
    }));
  }

  async nonce(wallet: Address): Promise<string> {
    return nonceSchema.parse(await this.request("POST", "/v1/auth/nonce", { wallet })).nonce;
  }

  async setRule(wallet: Address, message: string, signature: Hex): Promise<void> {
    await this.request("PUT", `/v1/wallets/${wallet}/rule`, { message, signature });
  }

  async confirm(wallet: Address, tradeTx: Hash, saveTx: Hash): Promise<void> {
    await this.request("POST", `/v1/wallets/${wallet}/saves/confirm`, { sourceTxHash: tradeTx, saveTxHash: saveTx });
  }

  private async request(method: string, path: string, body?: unknown, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...this.callerHeaders,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const answer: unknown = await response.json().catch(() => undefined);
    if (response.ok) return answer;
    const refusal = errorSchema.safeParse(answer);
    throw refusal.success
      ? new ApiRefusal(response.status, refusal.data.error, refusal.data.detail)
      : new ApiRefusal(response.status, "unreadable_answer");
  }
}

function toRule(stored: z.infer<typeof ruleSchema>): Rule {
  const common = {
    enabled: stored.enabled,
    types: stored.types as TxType[],
    ...(stored.split === undefined
      ? {}
      : { split: { morphoBps: BigInt(stored.split.morphoBps), stocksBps: BigInt(stored.split.stocksBps) } }),
  };
  return stored.mode === "percent"
    ? { ...common, mode: "percent", rateBps: BigInt(stored.rateBps ?? "0") }
    : { ...common, mode: "fixed", fixedUsdMicros: BigInt(stored.fixedUsdMicros ?? "0") };
}

function toQuote(answer: z.infer<typeof allocationSchema>): UntrustedQuote {
  const { decision, ref, token, amount, to, txType, allocUsdMicros, ruleVersion, stocks } = answer;
  const quote = { decision, ref, token, amount, to, txType, allocUsdMicros, ruleVersion };
  return stocks?.buy ? { ...quote, stocks: { buy: stocks.buy as unknown as NonNullable<NonNullable<UntrustedQuote["stocks"]>["buy"]> } } : quote;
}
