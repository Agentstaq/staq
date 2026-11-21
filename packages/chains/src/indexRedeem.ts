import {
  encodeFunctionData,
  erc20Abi,
  maxUint256,
  parseAbi,
  parseEventLogs,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
} from "viem";
import { skip, type Skip } from "@staq/core";
import { BANKR_INDEX } from "./addresses.ts";

export type IndexRedeemClient = Pick<PublicClient, "readContract">;

export const indexVaultRedeemAbi = parseAbi([
  "function redeem(uint256 shares, address to, address[] listed, uint256[] minAmountsOut, address[] forfeit) returns (address[] tokens, uint256[] amounts, bool[] deferred)",
  "function claim(address token, address to) returns (uint256 paid)",
  "function claimOf(address token, address account) view returns (uint256)",
  "event Redeemed(address indexed owner, address indexed to, uint256 shares, address[] tokens, uint256[] amounts, bool[] deferred)",
]);

const lensRedeemAbi = parseAbi([
  "function previewRedeem(address vault, uint256 shares) view returns (address[] tokens, uint256[] amounts)",
  "error Locked()",
  "error PoolManagerUnlocked()",
  "error SellExceedsSupply()",
]);

const PREVIEW_REFUSALS: Record<string, string> = {
  Locked: "the index is in the middle of another operation",
  PoolManagerUnlocked: "the index is settling a trade in this block",
  SellExceedsSupply: "more shares than the index lets anyone redeem",
};

export interface IndexRedeemCall {
  readonly to: Address;
  readonly data: Hex;
  readonly value: 0n;
}

export interface RedeemedStock {
  readonly token: Address;
  readonly amount: bigint;
  readonly symbol?: string;
  readonly decimals?: number;
}

export interface RedeemOutcome {
  readonly shares: bigint;
  readonly stocks: readonly { readonly token: Address; readonly amount: bigint; readonly deferred: boolean }[];
}

export function encodeIndexRedeem(index: Address, shares: bigint, recipient: Address): IndexRedeemCall {
  return {
    to: index,
    data: encodeFunctionData({ abi: indexVaultRedeemAbi, functionName: "redeem", args: [shares, recipient, [], [], []] }),
    value: 0n,
  };
}

function revertName(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && typeof current === "object" && current !== null; depth += 1) {
    const name = (current as { data?: { errorName?: unknown } }).data?.errorName;
    if (typeof name === "string") return name;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

async function describeToken(client: IndexRedeemClient, token: Address): Promise<{ symbol?: string; decimals?: number }> {
  const [symbol, decimals] = await Promise.all([
    client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }).catch(() => undefined),
    client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }).catch(() => undefined),
  ]);
  return {
    ...(typeof symbol === "string" ? { symbol } : {}),
    ...(typeof decimals === "number" ? { decimals } : {}),
  };
}

export async function previewIndexRedeem(
  client: IndexRedeemClient,
  index: Address,
  shares: bigint
): Promise<RedeemedStock[] | Skip> {
  let tokens: readonly Address[];
  let amounts: readonly bigint[];
  try {
    [tokens, amounts] = await client.readContract({
      address: BANKR_INDEX.lens,
      abi: lensRedeemAbi,
      functionName: "previewRedeem",
      args: [index, shares],
    });
  } catch (error) {
    const name = revertName(error);
    return skip("unpriceable", name === undefined ? "the redeem could not be previewed" : `${name}: ${PREVIEW_REFUSALS[name]}`);
  }

  const unreadable = tokens.find((_, position) => amounts[position] === maxUint256);
  if (unreadable !== undefined) {
    return skip("unpriceable", `the index cannot read its balance of ${unreadable}, so a redeem would fail`);
  }

  return Promise.all(
    tokens.map(async (token, position) => ({ token, amount: amounts[position]!, ...(await describeToken(client, token)) }))
  );
}

export function readRedeemOutcome(logs: readonly Log[], index: Address, wallet: Address): RedeemOutcome | undefined {
  const events = parseEventLogs({ abi: indexVaultRedeemAbi, eventName: "Redeemed", logs: [...logs] }).filter(
    (event) =>
      event.address.toLowerCase() === index.toLowerCase() &&
      event.args.owner.toLowerCase() === wallet.toLowerCase() &&
      event.args.to.toLowerCase() === wallet.toLowerCase()
  );
  if (events.length !== 1) return undefined;
  const { shares, tokens, amounts, deferred } = events[0]!.args;
  return {
    shares,
    stocks: tokens.map((token, position) => ({ token, amount: amounts[position]!, deferred: deferred[position]! })),
  };
}
