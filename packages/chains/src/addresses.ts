import { getAddress, type Address } from "viem";

/**
 * Pinned Base mainnet addresses.
 *
 * These are checked in, checksummed, and verified at boot by `verifyAddresses`
 * rather than trusted blindly: a wrong token address here would value the wrong
 * asset, and a wrong feed address would price it against nothing. `/v1/health`
 * reports what the process actually loaded so drift is visible in production.
 */

export const BASE_CHAIN_ID = 8453;

export const TOKENS = {
  USDC: {
    address: getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"),
    symbol: "USDC",
    decimals: 6,
    isStable: true,
    isNative: false,
  },
  USDT: {
    address: getAddress("0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2"),
    symbol: "USDT",
    decimals: 6,
    isStable: true,
    isNative: false,
  },
  WETH: {
    address: getAddress("0x4200000000000000000000000000000000000006"),
    symbol: "WETH",
    decimals: 18,
    isStable: false,
    isNative: false,
  },
  ETH: {
    address: getAddress("0x0000000000000000000000000000000000000000"),
    symbol: "ETH",
    decimals: 18,
    isStable: false,
    isNative: true,
  },
} as const;

/** Allocation priority order, from the spec. */
/**
 * Everything a reserve can hold, and therefore everything balances are read
 * for and everything a user can claim.
 *
 * Wider than what may fund a save on purpose. A reserve is an address: anyone
 * can send anything to it, and earlier saves may have been funded from assets
 * no longer eligible. Narrowing this list would not move those funds, it would
 * only stop reporting them, and a balance that goes unreported is a balance
 * the owner does not know to claim.
 */
export const ALLOCATION_PRIORITY = [TOKENS.USDC, TOKENS.USDT, TOKENS.WETH, TOKENS.ETH] as const;

/**
 * What may fund a save. USDC only.
 *
 * A save is executed by the agent as a plain transfer, so every asset on this
 * list is an asset an agent is told to send. That makes the list a security
 * surface, not a convenience:
 *
 *   - Native ETH would require a non-zero transaction `value`, and `value` has
 *     no agreed unit across agent runtimes: a runtime reading "1" as ether
 *     rather than wei moves a whole ETH. That is why `allocateNative` was
 *     dropped from activation, and a native save is the same hazard. The hub's
 *     `minGasBuffer` cannot help here either, because it lives in
 *     `allocateNative` and a plain transfer never touches it.
 *   - WETH and USDT would mean a save whose asset the agent has to predict,
 *     and every asset but USDC sits idle: the one pinned vault takes USDC.
 *
 * So saving is USDC, every save earns, and the agent has exactly one token
 * address to check a quote against. A wallet holding no USDC skips with
 * `insufficient_balance`, which is a skip worth speaking up about.
 */
export const FUNDING_PRIORITY = [TOKENS.USDC] as const;

export const FEEDS = {
  /** Chainlink ETH/USD on Base. 8 decimals. */
  ethUsd: getAddress("0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70"),
  /** Chainlink L2 sequencer uptime feed on Base. */
  sequencerUptime: getAddress("0xBCF85224fc0756B9Fa45aA7892530B47e10b6433"),
} as const;

export const BANKR_INDEX = {
  hook: getAddress("0x2Fd0ba044Faa96A9d1B0f010C0Dac3F696aA2888"),
  priceModule: getAddress("0xb9E0157850D5646A6D317681e3b9f1AA415aE17f"),
  lens: getAddress("0x0E19BDeB4EF2443413926b9Daa72E484f63BB72b"),
  factory: getAddress("0x49a3A6D33110425099A9f070d22f576f592b46eB"),
} as const;

export const STAQ_INDEX_LAUNCHER = getAddress("0xee478415cc7a4576E6E03150223044127Eb4D6B2");

export const UNISWAP_V4 = {
  universalRouter: getAddress("0x6fF5693b99212Da76ad316178A184AB56D299b43"),
  quoter: getAddress("0x0d5e0F971ED27FBfF6c2837bf31316121532048D"),
  poolManager: getAddress("0x498581fF718922c3f8e6A244956aF099B2652b2b"),
  permit2: getAddress("0x000000000022D473030F116dDEE9F6B43aC78BA3"),
} as const;

/**
 * Canonical ERC-4337 EntryPoints. A Bankr smart account's real sender comes
 * from a `UserOperationEvent` emitted by one of these, never from `tx.from`,
 * which for a bundled UserOp is the bundler.
 */
export const ENTRY_POINTS = [
  getAddress("0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789"), // v0.6
  getAddress("0x0000000071727De22E5E9d8BAf0edAc6f37da032"), // v0.7
  getAddress("0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108"),
  getAddress("0x433709009B8330FDa32311DF1C2AFA402eD8D009"),
] as const;

export const STAQ_FEE_SAFE = getAddress("0xF709F05f17729e170628C6c57cC19b3D68d8a9De");

export const NATIVE_TOKEN: Address = TOKENS.ETH.address;

export function isNativeToken(address: Address): boolean {
  return address.toLowerCase() === NATIVE_TOKEN.toLowerCase();
}
