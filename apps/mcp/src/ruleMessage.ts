import type { Address } from "viem";
import { splitOf, type Rule } from "@staq/core";

export function formatRuleMessage(wallet: Address, rule: Rule, nonce: string, issuedAt: Date): string {
  const { morphoBps, stocksBps } = splitOf(rule);
  return [
    "STAQ rule update v2",
    `Wallet: ${wallet}`,
    "Chain: 8453",
    `Enabled: ${rule.enabled}`,
    `Mode: ${rule.mode}`,
    rule.mode === "percent" ? `Rate: ${rule.rateBps} bps` : `Amount: ${rule.fixedUsdMicros} usd-micros`,
    `Types: ${rule.types.join(",")}`,
    `Split: morpho=${morphoBps},stocks=${stocksBps}`,
    `Nonce: ${nonce}`,
    `Issued: ${issuedAt.toISOString()}`,
  ].join("\n");
}
