import { decodeEventLog, isAddressEqual, parseAbiItem, type Address, type Hash } from "viem";

/**
 * Whether a transaction really is the save it is reported to be.
 *
 * "Lifetime saved" used to be the sum of every allocation STAQ quoted, which
 * counts saves that were never sent: a blocked transfer, a dropped turn, a
 * quote someone merely looked at. A save counts only once its own transaction
 * is on chain, succeeded, and moved exactly the quoted amount of the quoted
 * token from the wallet into that wallet's reserve.
 */

const transferEvent = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)"
);

export interface SaveReceipt {
  readonly status: "success" | "reverted";
  readonly blockNumber: bigint;
  readonly logs: readonly { address: Address; topics: readonly Hash[]; data: Hash }[];
}

export function isSaveTransfer(
  receipt: SaveReceipt,
  expected: { wallet: Address; reserve: Address; token: Address; amount: bigint; notBefore: bigint }
): boolean {
  if (receipt.status !== "success") return false;
  // A save follows its trade. One mined earlier cannot be the save for it.
  if (receipt.blockNumber < expected.notBefore) return false;

  return receipt.logs.some((log) => {
    if (!isAddressEqual(log.address, expected.token)) return false;
    try {
      const { args } = decodeEventLog({
        abi: [transferEvent],
        data: log.data,
        topics: log.topics as [Hash, ...Hash[]],
      });
      return (
        isAddressEqual(args.from, expected.wallet) &&
        isAddressEqual(args.to, expected.reserve) &&
        args.value === expected.amount
      );
    } catch {
      return false;
    }
  });
}

export interface ExpectedBuy {
  readonly wallet: Address;
  readonly reserve: Address;
  readonly usdc: Address;
  readonly index: Address;
  readonly amountIn: bigint;
  readonly minAmountOut: bigint;
  readonly notBefore: bigint;
}

interface Transfer {
  readonly token: Address;
  readonly from: Address;
  readonly to: Address;
  readonly value: bigint;
}

function transfersIn(receipt: SaveReceipt): Transfer[] {
  return receipt.logs.flatMap((log) => {
    try {
      const { args } = decodeEventLog({ abi: [transferEvent], data: log.data, topics: log.topics as [Hash, ...Hash[]] });
      return [{ token: log.address, from: args.from, to: args.to, value: args.value }];
    } catch {
      return [];
    }
  });
}

export function isIndexBuy(receipt: SaveReceipt, expected: ExpectedBuy): boolean {
  if (receipt.status !== "success" || receipt.blockNumber < expected.notBefore) return false;

  const transfers = transfersIn(receipt);
  const paid = transfers.some(
    (transfer) =>
      isAddressEqual(transfer.token, expected.usdc) &&
      isAddressEqual(transfer.from, expected.wallet) &&
      transfer.value === expected.amountIn
  );
  const delivered = transfers
    .filter((transfer) => isAddressEqual(transfer.token, expected.index) && isAddressEqual(transfer.to, expected.reserve))
    .reduce((sum, transfer) => sum + transfer.value, 0n);

  return paid && delivered >= expected.minAmountOut && delivered > 0n;
}

export interface QuotedSave {
  readonly token: Address;
  readonly amount: bigint;
  readonly allocUsdMicros: bigint;
  readonly buy?: { readonly index: Address; readonly amountIn: bigint; readonly minAmountOut: bigint };
}

export interface ReportedSave {
  readonly wallet: Address;
  readonly reserve: Address;
  readonly notBefore: bigint;
  readonly allocate?: SaveReceipt;
  readonly buy?: SaveReceipt;
}

export type ConfirmError = "not_the_save" | "not_the_buy" | "save_missing" | "unexpected_save";

export type ConfirmCheck =
  | { readonly confirmed: true; readonly savedUsdMicros: bigint; readonly indexBought?: bigint }
  | { readonly confirmed: false; readonly error: ConfirmError };

export function checkReportedSave(quoted: QuotedSave, reported: ReportedSave): ConfirmCheck {
  const refuse = (error: ConfirmError): ConfirmCheck => ({ confirmed: false, error });
  const landedBuy = reported.buy?.status === "success" ? reported.buy : undefined;
  const allocated = (amount: bigint) =>
    reported.allocate !== undefined &&
    isSaveTransfer(reported.allocate, {
      wallet: reported.wallet,
      reserve: reported.reserve,
      token: quoted.token,
      amount,
      notBefore: reported.notBefore,
    });

  if (quoted.buy === undefined) {
    if (landedBuy !== undefined) return refuse("not_the_buy");
    if (reported.allocate === undefined) return refuse("save_missing");
    return allocated(quoted.amount) ? { confirmed: true, savedUsdMicros: quoted.allocUsdMicros } : refuse("not_the_save");
  }

  if (landedBuy === undefined) {
    if (reported.allocate === undefined) return refuse("save_missing");
    return allocated(quoted.amount + quoted.buy.amountIn)
      ? { confirmed: true, savedUsdMicros: quoted.allocUsdMicros, indexBought: 0n }
      : refuse("not_the_save");
  }

  const bought = isIndexBuy(landedBuy, {
    wallet: reported.wallet,
    reserve: reported.reserve,
    usdc: quoted.token,
    index: quoted.buy.index,
    amountIn: quoted.buy.amountIn,
    minAmountOut: quoted.buy.minAmountOut,
    notBefore: reported.notBefore,
  });
  if (!bought) return refuse("not_the_buy");

  if (quoted.amount === 0n) {
    if (reported.allocate !== undefined) return refuse("unexpected_save");
  } else {
    if (reported.allocate === undefined) return refuse("save_missing");
    if (!allocated(quoted.amount)) return refuse("not_the_save");
  }

  return { confirmed: true, savedUsdMicros: quoted.allocUsdMicros, indexBought: quoted.buy.amountIn };
}
