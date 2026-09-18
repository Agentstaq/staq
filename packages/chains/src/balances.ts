import type { Address } from "viem";
import { erc20Abi } from "viem";
import type { BaseClient } from "./client.ts";

export interface TokenSpec {
  readonly address: Address;
  readonly symbol: string;
  readonly decimals: number;
  readonly isNative: boolean;
}

/**
 * Balances for a wallet across the supported assets, read at a single pinned
 * block so that the numbers agree with each other. Reading them one at a time
 * across blocks lets a balance change mid-decision.
 */
export async function readBalances(
  client: BaseClient,
  wallet: Address,
  tokens: readonly TokenSpec[],
  blockNumber?: bigint
): Promise<Map<Address, bigint>> {
  const erc20s = tokens.filter((token) => !token.isNative);

  const [native, results] = await Promise.all([
    client.getBalance(blockNumber === undefined ? { address: wallet } : { address: wallet, blockNumber }),
    erc20s.length === 0
      ? Promise.resolve([])
      : client.multicall({
          allowFailure: false,
          ...(blockNumber === undefined ? {} : { blockNumber }),
          contracts: erc20s.map((token) => ({
            address: token.address,
            abi: erc20Abi,
            functionName: "balanceOf" as const,
            args: [wallet] as const,
          })),
        }),
  ]);

  const balances = new Map<Address, bigint>();
  erc20s.forEach((token, index) => {
    balances.set(token.address, results[index] as bigint);
  });

  const nativeToken = tokens.find((token) => token.isNative);
  if (nativeToken) balances.set(nativeToken.address, native);

  return balances;
}

/**
 * Current allowance for a spender. Used to tell the agent whether an approval
 * is needed before a save, so it never blindly sends an approval it does not
 * need or skips one it does.
 */
export async function readAllowance(
  client: BaseClient,
  token: Address,
  owner: Address,
  spender: Address
): Promise<bigint> {
  return client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "allowance",
    args: [owner, spender],
  });
}
