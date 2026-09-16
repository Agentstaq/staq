import { z } from "zod";

// Database Schemas simulating our Postgres layout

export const RuleSchema = z.object({
  wallet: z.string(),
  version: z.number(),
  enabled: z.boolean(),
  mode: z.enum(["percent", "fixed"]),
  fixed_usd_micros: z.bigint().optional(),
  rate_bps: z.bigint().optional(),
  types: z.array(z.string()),
  message: z.string(),
  signature: z.string(),
  created_at: z.date()
});

export const NonceSchema = z.object({
  nonce: z.string(),
  wallet: z.string(),
  expires_at: z.date(),
  used_at: z.date().optional()
});

export const QuoteSchema = z.object({
  ref: z.string(), // PK
  wallet: z.string(),
  chain_id: z.number(),
  source_tx: z.string(),
  rule_version: z.number(),
  tx_type: z.string(),
  value_usd_micros: z.bigint(),
  alloc_usd_micros: z.bigint(),
  token: z.string(),
  amount: z.bigint(),
  price_source: z.string(),
  decision: z.string(),
  skip_reason: z.string().optional(),
  created_at: z.date()
});

// Mock DB Storage
export const db = {
    rules: new Map<string, z.infer<typeof RuleSchema>>(),
    nonces: new Map<string, z.infer<typeof NonceSchema>>(),
    quotes: new Map<string, z.infer<typeof QuoteSchema>>()
};
