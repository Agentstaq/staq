import { parseAbi, type Address, type PublicClient } from "viem";
import { isSkip, skip, type Skip } from "@staq/core";
import { BANKR_INDEX } from "./addresses.ts";
import { readIndexNav } from "./bankrIndex.ts";
import { readTokenLabels } from "./tokenLabel.ts";

export type IndexCompositionClient = Pick<PublicClient, "readContract" | "multicall">;

export const indexLensCompositionAbi = parseAbi([
  "struct ComponentView { address token; uint8 lifecycle; uint256 held; uint256 claims; uint16 targetBps; bool priceOk; uint256 priceUsdE18; uint8 mode; uint64 observedAt; uint256 valueUsdE18; uint16 weightBps; uint8 status; bytes32 stableVenue; bytes32 wethVenue; }",
  "function composition(address vault) view returns (ComponentView[])",
]);

export const STOCK_LIFECYCLES = ["none", "active", "legacy"] as const;
export const STOCK_STATUSES = [
  "ok",
  "disabled",
  "transfer_paused",
  "holder_blocked",
  "oracle_paused",
  "multiplier_pending",
  "multiplier_unacked",
] as const;

export type StockLifecycle = (typeof STOCK_LIFECYCLES)[number] | "unknown";
export type StockStatus = (typeof STOCK_STATUSES)[number] | "unknown";

export interface IndexStock {
  readonly token: Address;
  readonly symbol?: string;
  readonly decimals?: number;
  readonly lifecycle: StockLifecycle;
  readonly status: StockStatus;
  readonly held: bigint;
  readonly weightBps: number;
  readonly targetBps: number;
  readonly valueUsdMicros?: bigint;
}

export interface IndexComposition {
  readonly index: Address;
  readonly complete: boolean;
  readonly sharePriceUsdMicros?: bigint;
  readonly stocks: readonly IndexStock[];
}

const USD_E18_PER_USD_MICRO = 10n ** 12n;

function named<T extends string>(names: readonly T[], position: number): T | "unknown" {
  return names[position] ?? "unknown";
}

export async function readIndexComposition(
  client: IndexCompositionClient,
  index: Address
): Promise<IndexComposition | Skip> {
  let views;
  try {
    views = await client.readContract({
      address: BANKR_INDEX.lens,
      abi: indexLensCompositionAbi,
      functionName: "composition",
      args: [index],
    });
  } catch {
    return skip("unpriceable", "the index's composition could not be read");
  }
  if (views.length === 0) return skip("unpriceable", "Bankr's lens does not know this index");

  const [nav, labels] = await Promise.all([
    readIndexNav(client, index),
    readTokenLabels(
      client,
      views.map((view) => view.token)
    ),
  ]);
  const complete = !isSkip(nav) && nav.complete;

  return {
    index,
    complete,
    ...(complete ? { sharePriceUsdMicros: nav.navPerShareE18 / USD_E18_PER_USD_MICRO } : {}),
    stocks: views.map((view, position) => ({
      token: view.token,
      ...labels[position],
      lifecycle: named(STOCK_LIFECYCLES, view.lifecycle),
      status: named(STOCK_STATUSES, view.status),
      held: view.held,
      weightBps: view.weightBps,
      targetBps: view.targetBps,
      ...(view.priceOk ? { valueUsdMicros: view.valueUsdE18 / USD_E18_PER_USD_MICRO } : {}),
    })),
  };
}
