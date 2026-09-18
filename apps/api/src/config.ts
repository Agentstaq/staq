import { getAddress, type Address } from "viem";
import { z } from "zod";

/**
 * Configuration.
 *
 * Every secret comes from the environment and is read exactly once, here. No
 * secret is ever returned from an endpoint, written to a log, or included in an
 * error message; `publicConfig()` is the only thing routes may echo.
 */

const addressSchema = z
  .string()
  .regex(/^0x[a-fA-F0-9]{40}$/, "not an address")
  .transform((value) => getAddress(value));

/**
 * An unset variable in a `.env` file arrives as `""`, not as absent. Treating
 * those as missing is what lets `.env.example` ship with blank optional keys
 * without the process refusing to boot.
 */
const optionalString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().min(1).optional()
);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),

  DATABASE_URL: z.string().min(1),

  BASE_RPC_PRIMARY: z.string().url(),
  BASE_RPC_FALLBACK: z.string().url(),

  /** Dynamic. Absent in read-only deployments, which simply cannot sign. */
  DYNAMIC_ENVIRONMENT_ID: optionalString,
  DYNAMIC_AUTH_TOKEN: optionalString,

  /**
   * How the reserve signs. `delegated` is the non-custodial path: the user owns
   * the Dynamic wallet and grants a scoped delegation. `server_wallet` means
   * this backend holds key material for every reserve, so it is refused in
   * production unless someone deliberately acknowledges that.
   */
  RESERVE_CUSTODY: z.enum(["delegated", "server_wallet"]).default("delegated"),
  ACKNOWLEDGE_CUSTODIAL_RESERVES: z.coerce.boolean().default(false),

  /** Per-transaction and daily ceilings applied to every reserve. */
  MAX_PER_TX_USD: z.coerce.number().positive().default(1_000),
  MAX_PER_DAY_USD: z.coerce.number().positive().default(5_000),

  /** Native balance a wallet must keep after a save, in wei. */
  MIN_GAS_BUFFER_WEI: z.coerce.bigint().default(2_000_000_000_000_000n), // 0.002 ETH

  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(60),
});

export type Env = z.infer<typeof envSchema>;

export interface Config {
  readonly env: Env;
  readonly rpcUrls: readonly string[];
  readonly maxPerTxUsdMicros: bigint;
  readonly maxPerDayUsdMicros: bigint;
  readonly minGasBufferWei: bigint;
  readonly canSign: boolean;
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(source);

  if (!parsed.success) {
    // Names only. Printing the values would print the secrets.
    const missing = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new Error(`Invalid configuration: ${missing}`);
  }

  const env = parsed.data;

  if (
    env.NODE_ENV === "production" &&
    env.RESERVE_CUSTODY === "server_wallet" &&
    !env.ACKNOWLEDGE_CUSTODIAL_RESERVES
  ) {
    throw new Error(
      "RESERVE_CUSTODY=server_wallet means this backend can move every user's savings. " +
        "Set ACKNOWLEDGE_CUSTODIAL_RESERVES=true to run it in production deliberately."
    );
  }

  return {
    env,
    rpcUrls: [env.BASE_RPC_PRIMARY, env.BASE_RPC_FALLBACK],
    maxPerTxUsdMicros: BigInt(Math.round(env.MAX_PER_TX_USD * 1_000_000)),
    maxPerDayUsdMicros: BigInt(Math.round(env.MAX_PER_DAY_USD * 1_000_000)),
    minGasBufferWei: env.MIN_GAS_BUFFER_WEI,
    canSign: Boolean(env.DYNAMIC_ENVIRONMENT_ID && env.DYNAMIC_AUTH_TOKEN),
  };
}

/** The only configuration a response may contain. */
export function publicConfig(config: Config) {
  return {
    chainId: 8453,
    custodyModel: config.env.RESERVE_CUSTODY,
    signingAvailable: config.canSign,
    limits: {
      maxPerTxUsdMicros: config.maxPerTxUsdMicros.toString(),
      maxPerDayUsdMicros: config.maxPerDayUsdMicros.toString(),
      minGasBufferWei: config.minGasBufferWei.toString(),
    },
  };
}

export type { Address };
