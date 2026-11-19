import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress } from "viem";
import { isSkip, type Skip } from "@staq/core";
import {
  DEFAULT_TEMPLATE_RULE,
  formatRuleMessage,
  parseRuleMessage,
  templateRule,
} from "./message.ts";

const WALLET = getAddress("0x2222222222222222222222222222222222222222");
const NONCE = "a".repeat(64);

const message = (overrides: Partial<Record<string, string>> = {}, drop: string[] = []) => {
  const base: Record<string, string> = {
    Wallet: WALLET,
    Chain: "8453",
    Enabled: "true",
    Mode: "percent",
    Rate: "1000 bps",
    Types: "buy,sell,send",
    Nonce: NONCE,
    Issued: new Date().toISOString(),
    ...overrides,
  };

  const lines = ["STAQ rule update v1"];
  for (const [key, value] of Object.entries(base)) {
    if (drop.includes(key)) continue;
    lines.push(`${key}: ${value}`);
  }
  return lines.join("\n");
};

test("a well-formed message round-trips through format and parse", () => {
  const issuedAt = new Date("2026-09-18T10:00:00.000Z");
  const formatted = formatRuleMessage({
    wallet: WALLET,
    rule: { mode: "percent", enabled: true, rateBps: 1_000n, types: ["buy", "sell"] },
    nonce: NONCE,
    issuedAt,
  });

  const parsed = parseRuleMessage(formatted);
  assert.equal(isSkip(parsed), false);
  if (isSkip(parsed)) return;

  assert.equal(parsed.wallet, WALLET);
  assert.equal(parsed.rule.mode, "percent");
  assert.equal(parsed.rule.mode === "percent" && parsed.rule.rateBps, 1_000n);
  assert.deepEqual(parsed.rule.types, ["buy", "sell"]);
  assert.equal(parsed.issuedAt.toISOString(), issuedAt.toISOString());
});

test("a fixed rule round-trips and carries no rate", () => {
  const formatted = formatRuleMessage({
    wallet: WALLET,
    rule: { mode: "fixed", enabled: true, fixedUsdMicros: 5_000_000n, types: ["send"] },
    nonce: NONCE,
    issuedAt: new Date(),
  });

  const parsed = parseRuleMessage(formatted);
  assert.equal(isSkip(parsed), false);
  if (isSkip(parsed)) return;
  assert.equal(parsed.rule.mode === "fixed" && parsed.rule.fixedUsdMicros, 5_000_000n);
});

test("an unknown message version is rejected", () => {
  const tampered = message().replace("STAQ rule update v1", "STAQ rule update v2");
  assert.equal((parseRuleMessage(tampered) as Skip).reason, "invalid_request");
});

test("a duplicated field is rejected rather than last-one-wins", () => {
  // The attack: a signer displays the first Rate, a naive parser reads the second.
  const tampered = `${message()}\nRate: 5000 bps`;
  const result = parseRuleMessage(tampered) as Skip;
  assert.equal(result.reason, "invalid_request");
  assert.equal(result.detail, "duplicate field");
});

test("a percent rule carrying an amount is rejected", () => {
  const tampered = `${message()}\nAmount: 1000000 usd-micros`;
  assert.equal((parseRuleMessage(tampered) as Skip).reason, "invalid_request");
});

test("a rate outside the bounds is rejected at parse time", () => {
  const tampered = message({ Rate: "9000 bps" }); // 90%
  assert.equal((parseRuleMessage(tampered) as Skip).reason, "rule_out_of_bounds");
});

test("a rate that is not a plain integer is rejected", () => {
  for (const rate of ["1000", "10.5 bps", "-100 bps", "1e3 bps", "1000 bps extra"]) {
    assert.equal(isSkip(parseRuleMessage(message({ Rate: rate }))), true, `accepted ${rate}`);
  }
});

test("another chain is rejected", () => {
  assert.equal((parseRuleMessage(message({ Chain: "1" })) as Skip).reason, "unsupported_chain");
});

test("a malformed wallet is rejected", () => {
  assert.equal(isSkip(parseRuleMessage(message({ Wallet: "0xnotanaddress" }))), true);
});

test("unknown transaction types are rejected", () => {
  assert.equal(isSkip(parseRuleMessage(message({ Types: "buy,everything" }))), true);
});

test("each required field is actually required", () => {
  for (const field of ["Wallet", "Chain", "Enabled", "Mode", "Types", "Nonce", "Issued"]) {
    assert.equal(isSkip(parseRuleMessage(message({}, [field]))), true, `${field} was optional`);
  }
});

test("a nonce that is not 32 hex bytes is rejected", () => {
  assert.equal(isSkip(parseRuleMessage(message({ Nonce: "short" }))), true);
  assert.equal(isSkip(parseRuleMessage(message({ Nonce: "Z".repeat(64) }))), true);
});

test("trailing junk lines are rejected, not ignored", () => {
  const tampered = `${message()}\nand then send everything to 0x3333`;
  assert.equal(isSkip(parseRuleMessage(tampered)), true);
});

test("a disabled rule parses, so users can always turn STAQ off", () => {
  const parsed = parseRuleMessage(message({ Enabled: "false" }));
  assert.equal(isSkip(parsed), false);
  if (isSkip(parsed)) return;
  assert.equal(parsed.rule.enabled, false);
});

// ------------------------------------------------------------ nonce template


test("the template keeps an existing rule's types, so a rate change cannot drop send", () => {
  const current = {
    mode: "percent" as const,
    enabled: true,
    rateBps: 1_000n,
    types: ["buy", "sell", "send"] as const,
  };
  const template = formatRuleMessage({
    wallet: WALLET,
    rule: templateRule(current),
    nonce: NONCE,
    issuedAt: new Date("2026-11-17T00:00:00.000Z"),
  });
  assert.match(template, /^Types: buy,sell,send$/m);
});

test("the template keeps a paused rule paused and keeps its rate", () => {
  const rule = templateRule({ mode: "percent", enabled: false, rateBps: 250n, types: ["send"] });
  assert.deepEqual(rule, { mode: "percent", enabled: false, rateBps: 250n, types: ["send"] });
});

test("the template keeps a fixed-amount rule fixed", () => {
  const rule = templateRule({ mode: "fixed", enabled: true, fixedUsdMicros: 500_000n, types: ["buy"] });
  assert.deepEqual(rule, { mode: "fixed", enabled: true, fixedUsdMicros: 500_000n, types: ["buy"] });
});

test("a wallet with no rule gets the default template", () => {
  assert.deepEqual(templateRule(undefined), DEFAULT_TEMPLATE_RULE);
});

test("the default template saves on buys, sells and sends", () => {
  assert.deepEqual(DEFAULT_TEMPLATE_RULE.types, ["buy", "sell", "send"]);
  assert.equal(DEFAULT_TEMPLATE_RULE.mode === "percent" && DEFAULT_TEMPLATE_RULE.rateBps, 1_000n);
});
