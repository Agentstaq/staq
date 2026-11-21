import type { Address, Hex } from "viem";
import { isSkip, type Skip } from "@staq/core";
import { encodeIndexRedeem, type IndexHolding, type RedeemedStock } from "@staq/chains";

export interface ConvertChain {
  indexHolding(index: Address, holder: Address): Promise<IndexHolding | Skip>;
  previewIndexRedeem(index: Address, shares: bigint): Promise<RedeemedStock[] | Skip>;
}

export interface ConvertRequest {
  readonly wallet: Address;
  readonly shares: bigint;
  readonly index?: Address;
}

export interface ConvertInstruction {
  readonly to: Address;
  readonly data: Hex;
  readonly value: "0";
  readonly description: string;
}

export type ConvertAnswer =
  | {
      readonly decision: "execute";
      readonly shares: bigint;
      readonly instruction: ConvertInstruction;
      readonly stocks: readonly RedeemedStock[];
    }
  | { readonly decision: "skip"; readonly reason: string; readonly detail?: string };

function skipped(reason: string, detail?: string): ConvertAnswer {
  return detail === undefined ? { decision: "skip", reason } : { decision: "skip", reason, detail };
}

export async function planStocksConvert(request: ConvertRequest, chain: ConvertChain): Promise<ConvertAnswer> {
  const { index, wallet, shares } = request;
  if (index === undefined) return skipped("no_index", "STAQ has no stock index yet");

  const holding = await chain.indexHolding(index, wallet);
  if (isSkip(holding)) return skipped(holding.reason, holding.detail);
  if (holding.shares < shares) {
    return skipped("insufficient_balance", `the wallet holds ${holding.shares} shares of the index`);
  }

  const stocks = await chain.previewIndexRedeem(index, shares);
  if (isSkip(stocks)) return skipped(stocks.reason, stocks.detail);

  const call = encodeIndexRedeem(index, shares, wallet);
  return {
    decision: "execute",
    shares,
    instruction: {
      to: call.to,
      data: call.data,
      value: "0",
      description: "turn your STAQ stock index shares into the stocks they hold, paid to your wallet",
    },
    stocks,
  };
}
