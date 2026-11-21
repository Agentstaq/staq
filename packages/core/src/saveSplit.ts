import { applyBasisPoints, isDust, type TokenBaseUnits } from "./money.ts";
import type { RuleSplit } from "./rules.ts";

export interface SaveSplitInput {
  readonly save: TokenBaseUnits;
  readonly split: RuleSplit;
  readonly waitingForStocks: TokenBaseUnits;
  readonly buyMinimum?: TokenBaseUnits;
}

export interface SaveSplit {
  readonly buy: TokenBaseUnits;
  readonly allocate: TokenBaseUnits;
  readonly stocksShare: TokenBaseUnits;
  readonly waitingAfter: TokenBaseUnits;
}

export function splitSave(input: SaveSplitInput): SaveSplit {
  if (input.save < 0n) throw new RangeError("splitSave: negative save");
  if (input.waitingForStocks < 0n) throw new RangeError("splitSave: negative waiting amount");

  const stocksShare = applyBasisPoints(input.save, input.split.stocksBps);
  const owedToStocks = input.waitingForStocks + stocksShare;
  const allToMorpho = { buy: 0n, allocate: input.save, stocksShare, waitingAfter: owedToStocks };
  if (input.buyMinimum === undefined || input.split.stocksBps === 0n) return allToMorpho;

  const affordable = owedToStocks < input.save ? owedToStocks : input.save;
  const buy = isDust(input.save - affordable) ? input.save : affordable;
  if (buy < input.buyMinimum) return allToMorpho;

  return {
    buy,
    allocate: input.save - buy,
    stocksShare,
    waitingAfter: owedToStocks > buy ? owedToStocks - buy : 0n,
  };
}
