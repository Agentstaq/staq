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
 * What may fund a save, in order of preference.
 *
 * Stablecoins first, because a save is money set aside and a dollar amount
 * stays the amount that was set aside. WETH and native ETH follow so that a
 * wallet holding no stablecoin can still save rather than skipping forever.
 *
 * Native ETH is last and needs the save plus `minGasBuffer`, so a save can
 * never leave a wallet unable to pay for its next transaction.
 */
export const FUNDING_PRIORITY = [TOKENS.USDC, TOKENS.USDT, TOKENS.WETH, TOKENS.ETH] as const;

export const FEEDS = {
  /** Chainlink ETH/USD on Base. 8 decimals. */
  ethUsd: getAddress("0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70"),
  /** Chainlink L2 sequencer uptime feed on Base. */
  sequencerUptime: getAddress("0xBCF85224fc0756B9Fa45aA7892530B47e10b6433"),
} as const;

/**
 * Canonical ERC-4337 EntryPoints. A Bankr smart account's real sender comes
 * from a `UserOperationEvent` emitted by one of these, never from `tx.from`,
 * which for a bundled UserOp is the bundler.
 */
export const ENTRY_POINTS = [
  getAddress("0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789"), // v0.6
  getAddress("0x0000000071727De22E5E9d8BAf0edAc6f37da032"), // v0.7
] as const;

export const NATIVE_TOKEN: Address = TOKENS.ETH.address;

export function isNativeToken(address: Address): boolean {
  return address.toLowerCase() === NATIVE_TOKEN.toLowerCase();
}
