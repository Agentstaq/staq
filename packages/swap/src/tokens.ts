import { getAddress, zeroAddress, type Address } from "viem";
import { FEEDS, TOKENS } from "@staq/chains";

export const HUB = getAddress("0xBAd52264820F196258728ddBd2B6eE9076042b5A");
export const FEE_RECIPIENT = getAddress("0xF709F05f17729e170628C6c57cC19b3D68d8a9De");
export const SWAP_FEE_BPS = 50n;
export const MIN_SWAP_USDC = 1_000_000n;
export const MAX_SWAP_USDC = 1_000_000_000n;
export const MAX_SAVE_BPS = 5_000n;
export const SLIPPAGE_BPS = 100n;
export const MAX_PRICE_GAP_BPS = 300n;
export const DEADLINE_SECONDS = 1_200n;
export const APPROVAL_SECONDS = 1_800n;

export const USDC = TOKENS.USDC.address;
export const WETH = TOKENS.WETH.address;

export const TOKEN_SYMBOLS = ["USDC", "ETH", "cbBTC", "AERO", "VIRTUAL", "BNKR", "DOZEN"] as const;
export type TokenSymbol = (typeof TOKEN_SYMBOLS)[number];
export type TradedSymbol = Exclude<TokenSymbol, "USDC">;
export type PoolSymbol = Exclude<TradedSymbol, "DOZEN">;

export interface Token {
  readonly symbol: TokenSymbol;
  readonly name: string;
  readonly address: Address;
  readonly decimals: number;
}

export const SWAP_TOKENS: { readonly [S in TokenSymbol]: Token & { readonly symbol: S } } = {
  USDC: { symbol: "USDC", name: "US dollars", address: USDC, decimals: 6 },
  ETH: { symbol: "ETH", name: "Ether", address: zeroAddress, decimals: 18 },
  cbBTC: {
    symbol: "cbBTC",
    name: "Bitcoin, held by Coinbase",
    address: getAddress("0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf"),
    decimals: 8,
  },
  AERO: {
    symbol: "AERO",
    name: "Aerodrome",
    address: getAddress("0x940181a94A35A4569E4529A3CDfB74e38FD98631"),
    decimals: 18,
  },
  VIRTUAL: {
    symbol: "VIRTUAL",
    name: "Virtuals Protocol",
    address: getAddress("0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b"),
    decimals: 18,
  },
  BNKR: {
    symbol: "BNKR",
    name: "Bankr",
    address: getAddress("0x22aF33FE49fD1Fa80c7149773dDe5890D3c76F3b"),
    decimals: 18,
  },
  DOZEN: {
    symbol: "DOZEN",
    name: "STAQ's index of 12 stocks",
    address: getAddress("0x4d96130C590aE8e40fFA863b5e10AD8e198a7342"),
    decimals: 18,
  },
};

export const STOCKS_INDEX = SWAP_TOKENS.DOZEN.address;
export const STOCKS_INDEX_SALT = "0x5530b1083a9d7d673a8a505df028a1466b374a6b891ed57cf79442fccedc5f8e";

export interface Hop {
  readonly fee: number;
  readonly to: Address;
}

const direct = (token: Address, fee: number): Hop[] => [{ fee, to: token }];
const throughWeth = (token: Address, first: number, second: number): Hop[] => [
  { fee: first, to: WETH },
  { fee: second, to: token },
];
const { cbBTC, AERO, VIRTUAL, BNKR } = SWAP_TOKENS;

export const ROUTES_FROM_USDC: { readonly [S in PoolSymbol]: readonly (readonly Hop[])[] } = {
  ETH: [direct(WETH, 100), direct(WETH, 500), direct(WETH, 3_000)],
  cbBTC: [direct(cbBTC.address, 500), throughWeth(cbBTC.address, 100, 500), throughWeth(cbBTC.address, 500, 500)],
  AERO: [direct(AERO.address, 500), throughWeth(AERO.address, 100, 3_000), throughWeth(AERO.address, 500, 3_000)],
  VIRTUAL: [
    throughWeth(VIRTUAL.address, 100, 500),
    throughWeth(VIRTUAL.address, 500, 500),
    direct(VIRTUAL.address, 3_000),
  ],
  BNKR: [throughWeth(BNKR.address, 100, 10_000), throughWeth(BNKR.address, 500, 10_000)],
};

export type Reference =
  | { readonly kind: "feed"; readonly feed: Address; readonly maxAgeSeconds: bigint }
  | { readonly kind: "average"; readonly pool: Address; readonly seconds: number };

export const ETH_REFERENCE = { kind: "feed", feed: FEEDS.ethUsd, maxAgeSeconds: 3_600n } as const;

export const REFERENCES: { readonly [S in PoolSymbol]: Reference } = {
  ETH: ETH_REFERENCE,
  cbBTC: { kind: "feed", feed: getAddress("0x07DA0E54543a844a80ABE69c8A12F22B3aA59f9D"), maxAgeSeconds: 3_600n },
  AERO: { kind: "feed", feed: getAddress("0x4EC5970fC728C5f65ba413992CD5fF6FD70fcfF0"), maxAgeSeconds: 90_000n },
  VIRTUAL: { kind: "feed", feed: getAddress("0xEaf310161c9eF7c813A14f8FEF6Fb271434019F7"), maxAgeSeconds: 90_000n },
  BNKR: { kind: "average", pool: getAddress("0xAEC085E5A5CE8d96A7bDd3eB3A62445d4f6CE703"), seconds: 1_800 },
};

export const swapFeeBps = (token: TradedSymbol): bigint => (token === "DOZEN" ? 0n : SWAP_FEE_BPS);
