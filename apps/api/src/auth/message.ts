import { getAddress, isAddress, type Address } from "viem";
import {
  ALL_MORPHO,
  isSkip,
  skip,
  splitOf,
  validateRule,
  TX_TYPES,
  type Rule,
  type RuleSplit,
  type Skip,
  type TxType,
} from "@staq/core";

/**
 * The signed rule message.
 *
 * Plain text, because the user's wallet will show it to them and they should be
 * able to read exactly what they are agreeing to. Parsing is strict: exact line
 * order, exact labels, no unknown lines, no duplicates. A lenient parser is how
 * a message that reads "1%" to a human gets stored as 100%.
 */

export const MESSAGE_VERSION = "STAQ rule update v2";
export const MESSAGE_VERSION_V1 = "STAQ rule update v1";

export interface RuleMessage {
  readonly wallet: Address;
  readonly rule: Rule;
  readonly nonce: string;
  readonly issuedAt: Date;
}

export function formatRuleMessage(input: RuleMessage): string {
  const { morphoBps, stocksBps } = splitOf(input.rule);
  const lines = [
    MESSAGE_VERSION,
    `Wallet: ${input.wallet}`,
    `Chain: 8453`,
    `Enabled: ${input.rule.enabled}`,
    `Mode: ${input.rule.mode}`,
    input.rule.mode === "percent"
      ? `Rate: ${input.rule.rateBps} bps`
      : `Amount: ${input.rule.fixedUsdMicros} usd-micros`,
    `Types: ${input.rule.types.join(",")}`,
    `Split: morpho=${morphoBps},stocks=${stocksBps}`,
    `Nonce: ${input.nonce}`,
    `Issued: ${input.issuedAt.toISOString()}`,
  ];
  return lines.join("\n");
}

/**
 * The rule offered to a wallet that has never had one: 10% of every buy, sell
 * and send, which is what the skill offers. A default without "send" meant an
 * agent that signed the template verbatim silently never saved on sends.
 */
export const DEFAULT_TEMPLATE_RULE: Rule = {
  mode: "percent",
  enabled: true,
  rateBps: 1_000n,
  types: ["buy", "sell", "send"],
  split: ALL_MORPHO,
};

/**
 * The rule a nonce's template starts from.
 *
 * A wallet with a rule gets that rule back exactly, so an agent that edits one
 * field (the rate, or `Enabled`) and signs leaves every other field as it was.
 * Only a wallet with no rule gets the default.
 */
export function templateRule(current: Rule | undefined): Rule {
  if (!current) return DEFAULT_TEMPLATE_RULE;
  const split = splitOf(current);
  return current.mode === "percent"
    ? { mode: "percent", enabled: current.enabled, rateBps: current.rateBps, types: [...current.types], split }
    : {
        mode: "fixed",
        enabled: current.enabled,
        fixedUsdMicros: current.fixedUsdMicros,
        types: [...current.types],
        split,
      };
}

const LINE_PATTERN = /^([A-Za-z]+): (.+)$/;
const SPLIT_PATTERN = /^morpho=(\d+),stocks=(\d+)$/;
const V1_FIELDS = ["Wallet", "Chain", "Enabled", "Mode", "Types", "Nonce", "Issued"];
const V2_FIELDS = [...V1_FIELDS, "Split"];
const AMOUNT_FIELDS = ["Rate", "Amount"];

function parseSplit(raw: string): RuleSplit | Skip {
  const match = SPLIT_PATTERN.exec(raw);
  if (!match) return skip("invalid_request", "bad split");
  return { morphoBps: BigInt(match[1]!), stocksBps: BigInt(match[2]!) };
}

/**
 * Parse a signed message back into a rule.
 *
 * Everything the service acts on comes from here, not from the request body:
 * the body's job is to carry the message and the signature, and any field it
 * also happens to contain is ignored. Otherwise a caller could sign one rule
 * and have a different one applied.
 */
export function parseRuleMessage(message: string): RuleMessage | Skip {
  const lines = message.split("\n");

  const version = lines[0];
  if (version !== MESSAGE_VERSION && version !== MESSAGE_VERSION_V1) {
    return skip("invalid_request", "unknown message version");
  }
  const expected = version === MESSAGE_VERSION ? V2_FIELDS : V1_FIELDS;

  const fields = new Map<string, string>();
  for (const line of lines.slice(1)) {
    const match = LINE_PATTERN.exec(line);
    if (!match) return skip("invalid_request", "malformed line");

    const [, key, value] = match as unknown as [string, string, string];
    // A duplicated field is an attempt to have two readers disagree.
    if (fields.has(key)) return skip("invalid_request", "duplicate field");
    fields.set(key, value);
  }

  for (const key of fields.keys()) {
    if (!expected.includes(key) && !AMOUNT_FIELDS.includes(key)) {
      return skip("invalid_request", `unknown field ${key}`);
    }
  }
  for (const key of expected) {
    if (!fields.has(key)) return skip("invalid_request", `missing field ${key}`);
  }

  const walletRaw = fields.get("Wallet")!;
  if (!isAddress(walletRaw)) return skip("invalid_request", "bad wallet");
  const wallet = getAddress(walletRaw);

  if (fields.get("Chain") !== "8453") return skip("unsupported_chain");

  const enabledRaw = fields.get("Enabled")!;
  if (enabledRaw !== "true" && enabledRaw !== "false") {
    return skip("invalid_request", "bad enabled flag");
  }
  const enabled = enabledRaw === "true";

  const mode = fields.get("Mode")!;
  if (mode !== "percent" && mode !== "fixed") return skip("invalid_request", "bad mode");

  const types = fields.get("Types")!.split(",");
  if (types.some((type) => !TX_TYPES.includes(type as TxType))) {
    return skip("invalid_request", "bad types");
  }

  const split = version === MESSAGE_VERSION ? parseSplit(fields.get("Split")!) : ALL_MORPHO;
  if (isSkip(split)) return split;

  let rule: Rule;
  if (mode === "percent") {
    const rateRaw = fields.get("Rate");
    if (!rateRaw) return skip("invalid_request", "missing rate");
    const match = /^(\d+) bps$/.exec(rateRaw);
    if (!match) return skip("invalid_request", "bad rate");
    if (fields.has("Amount")) return skip("invalid_request", "percent rule carries an amount");
    rule = {
      mode: "percent",
      enabled,
      rateBps: BigInt(match[1]!),
      types: types as TxType[],
      split,
    };
  } else {
    const amountRaw = fields.get("Amount");
    if (!amountRaw) return skip("invalid_request", "missing amount");
    const match = /^(\d+) usd-micros$/.exec(amountRaw);
    if (!match) return skip("invalid_request", "bad amount");
    if (fields.has("Rate")) return skip("invalid_request", "fixed rule carries a rate");
    rule = {
      mode: "fixed",
      enabled,
      fixedUsdMicros: BigInt(match[1]!),
      types: types as TxType[],
      split,
    };
  }

  // Bounds are re-checked after parsing, never only in the UI or the skill.
  const bounds = validateRule(rule);
  if (bounds) return bounds;

  const nonce = fields.get("Nonce")!;
  if (!/^[0-9a-f]{64}$/.test(nonce)) return skip("invalid_request", "bad nonce");

  const issuedAt = new Date(fields.get("Issued")!);
  if (Number.isNaN(issuedAt.getTime())) return skip("invalid_request", "bad issued timestamp");

  return { wallet, rule, nonce, issuedAt };
}
