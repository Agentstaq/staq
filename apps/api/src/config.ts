import { getAddress, type Address, type Hex } from "viem";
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
const optionalAddress = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  addressSchema.optional()
);

const optionalSalt = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z
    .string()
    .regex(/^0x[a-fA-F0-9]{64}$/, "not a 32-byte salt")
    .transform((value) => value.toLowerCase() as Hex)
    .optional()
);

const optionalString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().min(1).optional()
);

/** A plain decimal dollar amount, e.g. "1000" or "12.50". */
const usdString = z
  .string()
  .regex(/^\d+(\.\d{1,6})?$/, "expected a dollar amount like 1000 or 12.50");

/**
 * Dollars to micro-dollars without touching a float.
 *
 * Splits on the decimal point and pads the fraction to six places, so the
 * result is exact for every input the schema accepts.
 */
export function usdToMicros(value: string): bigint {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
}

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),

  DATABASE_URL: z.string().min(1),

  BASE_RPC_PRIMARY: z.string().url(),
  BASE_RPC_FALLBACK: z.string().url(),

  /**
   * The deployed StaqHub. Every reserve address is derived from it.
   *
   * Optional so the service can run read-only before the contracts are
   * deployed, but `/v1/health` reports its absence and quotes refuse rather
   * than inventing a destination.
   */
  STAQ_HUB_ADDRESS: optionalAddress,

  STAQ_INDEX_ADDRESS: optionalAddress,
  STAQ_INDEX_SALT: optionalSalt,

  /** Dynamic. Absent in read-only deployments, which simply cannot sign. */
  DYNAMIC_ENVIRONMENT_ID: optionalString,
  DYNAMIC_AUTH_TOKEN: optionalString,

  /**
   * The operator server wallet: its non-sensitive metadata as JSON, its key
   * shares as JSON, and the password protecting them.
   *
   * The shares are key material on this server. `backUpToDynamic` makes them
   * recoverable, not remote: signing requires passing them, measured against
   * the live SDK. What they authorise is bounded on chain to moving a user's
   * savings between that user's own reserve and the single allowlisted vault,
   * never a withdrawal, so this is not a custody credential.
   *
   * All three must be present together or signing stays off.
   */
  DYNAMIC_OPERATOR_WALLET: optionalString,
  DYNAMIC_OPERATOR_KEY_SHARES: optionalString,
  DYNAMIC_WALLET_PASSWORD: optionalString,

  /**
   * How the reserve signs. `delegated` is the non-custodial path: the user owns
   * the Dynamic wallet and grants a scoped delegation. `server_wallet` means
   * this backend holds key material for every reserve, so it is refused in
   * production unless someone deliberately acknowledges that.
   */
  RESERVE_CUSTODY: z.enum(["delegated", "server_wallet"]).default("delegated"),
  ACKNOWLEDGE_CUSTODIAL_RESERVES: z.coerce.boolean().default(false),

  /**
   * Per-transaction and daily ceilings, as decimal dollar strings.
   *
   * Kept as strings and parsed to integers below rather than coerced to
   * numbers: these are money, and a float is how "1000.10" becomes
   * 1000.0999999999999 and a cap ends up a cent below what was configured.
   */
  MAX_PER_TX_USD: usdString.default("1000"),
  MAX_PER_DAY_USD: usdString.default("5000"),

  /** Native balance a wallet must keep after a save, in wei. */
  MIN_GAS_BUFFER_WEI: z.coerce.bigint().default(2_000_000_000_000_000n), // 0.002 ETH

  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_PER_IP_PER_MINUTE: z.coerce.number().int().positive().default(600),
  CLIENT_IP_HEADER: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.enum(["x-real-ip", "cf-connecting-ip"]).default("x-real-ip")
  ),

  /**
   * Browser origins allowed to call this API, comma separated.
   *
   * Empty by default, which sends no CORS headers at all and so allows no
   * browser origin. That is the right default for a service whose only other
   * caller is a server-side agent: a wildcard here would let any page on the
   * internet make authenticated-looking calls on a visitor's behalf.
   *
   * Credentials are never allowed, so nothing here can leak a cookie. The
   * authority to move funds is a signed message, not an origin.
   */
  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0)
    )
    .refine((origins) => !origins.includes("*"), "a wildcard CORS origin is not allowed"),

  /**
   * How much idle value must sit in a reserve before it is worth depositing
   * into the vault, as a decimal dollar amount.
   *
   * A knob rather than a constant because the right number depends on gas: a
   * deposit costs the operator a transaction, and moving a dollar to earn a
   * few basis points on it loses money. Lower it to exercise the vault path
   * on a small balance.
   */
  YIELD_MIN_IDLE_USD: usdString.default("25"),

  /** How often expired nonces are swept, in seconds. */
  NONCE_SWEEP_SECONDS: z.coerce.number().int().positive().default(600),
});

export type Env = z.infer<typeof envSchema>;

export interface Config {
  readonly env: Env;
  readonly rpcUrls: readonly string[];
  readonly maxPerTxUsdMicros: bigint;
  readonly maxPerDayUsdMicros: bigint;
  readonly minGasBufferWei: bigint;
  readonly yieldMinIdleUsdMicros: bigint;
  readonly canSign: boolean;
  readonly hubAddress?: Address;
  readonly indexAddress?: Address;
  readonly indexSalt?: Hex;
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
    maxPerTxUsdMicros: usdToMicros(env.MAX_PER_TX_USD),
    maxPerDayUsdMicros: usdToMicros(env.MAX_PER_DAY_USD),
    minGasBufferWei: env.MIN_GAS_BUFFER_WEI,
    yieldMinIdleUsdMicros: usdToMicros(env.YIELD_MIN_IDLE_USD),
    // Credentials alone are not enough to sign: without the operator wallet
    // and its shares the service can talk to Dynamic and still move nothing,
    // and reporting `signingAvailable: true` in that state would be a lie.
    canSign: Boolean(
      env.DYNAMIC_ENVIRONMENT_ID &&
        env.DYNAMIC_AUTH_TOKEN &&
        env.DYNAMIC_OPERATOR_WALLET &&
        env.DYNAMIC_OPERATOR_KEY_SHARES
    ),
    ...(env.STAQ_HUB_ADDRESS === undefined ? {} : { hubAddress: env.STAQ_HUB_ADDRESS }),
    ...(env.STAQ_INDEX_ADDRESS === undefined ? {} : { indexAddress: env.STAQ_INDEX_ADDRESS }),
    ...(env.STAQ_INDEX_SALT === undefined ? {} : { indexSalt: env.STAQ_INDEX_SALT }),
  };
}

/** The only configuration a response may contain. */
/**
 * @param signingAvailable what the process can actually do, which is not the
 *   same as what it was configured to do: an operator that failed to build
 *   leaves the service running without yield, and this must say so.
 */
export function publicConfig(config: Config, signingAvailable = config.canSign) {
  return {
    chainId: 8453,
    custodyModel: config.env.RESERVE_CUSTODY,
    signingAvailable,
    // Published so a misconfigured deployment is visible from outside rather
    // than presenting as "every quote skips" with no explanation.
    hubAddress: config.hubAddress ?? null,
    limits: {
      maxPerTxUsdMicros: config.maxPerTxUsdMicros.toString(),
      maxPerDayUsdMicros: config.maxPerDayUsdMicros.toString(),
      minGasBufferWei: config.minGasBufferWei.toString(),
    },
  };
}

export type { Address };
