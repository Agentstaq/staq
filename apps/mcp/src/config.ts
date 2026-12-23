import { z } from "zod";

const blankIsMissing = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  BASE_RPC_PRIMARY: z.preprocess(blankIsMissing, z.url().default("https://mainnet.base.org")),
  BASE_RPC_FALLBACK: z.preprocess(blankIsMissing, z.url().default("https://base-rpc.publicnode.com")),
  STAQ_API_URL: z.preprocess(blankIsMissing, z.url().default("https://api.agentstaq.xyz")),
  RATE_LIMIT_PER_IP_PER_MINUTE: z.coerce.number().int().positive().default(600),
  CLIENT_IP_HEADER: z.preprocess(blankIsMissing, z.enum(["x-real-ip", "cf-connecting-ip"]).default("x-real-ip")),
  SWAPS: z.preprocess(blankIsMissing, z.enum(["on", "off"]).default("on")),
});

export interface Config {
  readonly port: number;
  readonly rpcUrls: readonly string[];
  readonly apiUrl: string;
  readonly rateLimitPerIpPerMinute: number;
  readonly clientIpHeader: string;
  readonly swaps: boolean;
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`);
  }
  const env = parsed.data;
  return {
    port: env.PORT,
    rpcUrls: [env.BASE_RPC_PRIMARY, env.BASE_RPC_FALLBACK],
    apiUrl: env.STAQ_API_URL.replace(/\/+$/, ""),
    rateLimitPerIpPerMinute: env.RATE_LIMIT_PER_IP_PER_MINUTE,
    clientIpHeader: env.CLIENT_IP_HEADER,
    swaps: env.SWAPS === "on",
  };
}
