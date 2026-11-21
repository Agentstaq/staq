import { addressWord, normalizeHex, refuse, uintWord, type Refusal } from "./gate.ts";

export const INDEX_REDEEM_SELECTOR = "0x8f69a5f9";
export const INDEX_CLAIM_SELECTOR = "0x21c0b342";

export function encodeIndexRedeemCall(shares: bigint, recipient: string): string {
  const emptyListsAt = [0xa0n, 0xc0n, 0xe0n].map(uintWord).join("");
  const emptyLists = uintWord(0n).repeat(3);
  return `${INDEX_REDEEM_SELECTOR}${uintWord(shares)}${addressWord(recipient)}${emptyListsAt}${emptyLists}`;
}

export function encodeIndexClaimCall(token: string, recipient: string): string {
  return `${INDEX_CLAIM_SELECTOR}${addressWord(token)}${addressWord(recipient)}`;
}

export interface UntrustedInstruction {
  readonly to: string;
  readonly data: string;
  readonly value: string;
}

export interface CheckRedeemInput {
  readonly instruction: UntrustedInstruction;
  readonly pinnedIndex: string | undefined;
  readonly wallet: string;
  readonly shares: bigint;
}

export function checkRedeemInstruction(input: CheckRedeemInput): Refusal | undefined {
  const { instruction, pinnedIndex } = input;
  if (pinnedIndex === undefined) return refuse("index_mismatch", "no STAQ index is pinned in the skill");
  if (input.shares <= 0n) return refuse("amount_malformed", "a redeem of no shares is not a redeem");
  if (normalizeHex(instruction.to) !== normalizeHex(pinnedIndex)) {
    return refuse("index_mismatch", "the redeem is not addressed to the pinned STAQ index");
  }
  if (instruction.value !== "0") return refuse("value_not_zero", "the redeem carries native value");
  if (normalizeHex(instruction.data) !== encodeIndexRedeemCall(input.shares, input.wallet)) {
    return refuse("calldata_unexpected", "not a redeem of these shares, paid to this wallet, with nothing forfeited");
  }
  return undefined;
}
