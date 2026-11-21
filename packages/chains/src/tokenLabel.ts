import { erc20Abi, type Address, type PublicClient } from "viem";

export type TokenLabelClient = Pick<PublicClient, "multicall">;

export interface TokenLabel {
  readonly symbol?: string;
  readonly decimals?: number;
}

export async function readTokenLabels(client: TokenLabelClient, tokens: readonly Address[]): Promise<TokenLabel[]> {
  if (tokens.length === 0) return [];
  let answers: readonly { status: "success" | "failure"; result?: unknown }[];
  try {
    answers = await client.multicall({
      allowFailure: true,
      contracts: tokens.flatMap((token) => [
        { address: token, abi: erc20Abi, functionName: "symbol" } as const,
        { address: token, abi: erc20Abi, functionName: "decimals" } as const,
      ]),
    });
  } catch {
    return tokens.map(() => ({}));
  }
  return tokens.map((_, position) => {
    const symbol = answers[2 * position];
    const decimals = answers[2 * position + 1];
    return {
      ...(symbol?.status === "success" && typeof symbol.result === "string" ? { symbol: symbol.result } : {}),
      ...(decimals?.status === "success" && typeof decimals.result === "number" ? { decimals: decimals.result } : {}),
    };
  });
}
