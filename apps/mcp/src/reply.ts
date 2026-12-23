import { numberToHex, type Address, type Hex } from "viem";
import type { Call } from "./calls.ts";

export interface FollowUp {
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly fillIn?: string;
}

export interface SendableCall {
  readonly to: Address;
  readonly value: Hex;
  readonly data: Hex;
  readonly gas: Hex;
  readonly what: string;
}

export type NextStep =
  | {
      readonly do: "send_transactions";
      readonly chainId: 8453;
      readonly from: Address;
      readonly canBatch: boolean;
      readonly calls: readonly SendableCall[];
      readonly then: FollowUp;
    }
  | { readonly do: "sign_message"; readonly from: Address; readonly message: string; readonly then: FollowUp }
  | { readonly do: "ask_user"; readonly question: string; readonly then?: FollowUp }
  | { readonly do: "call_tool"; readonly then: FollowUp }
  | { readonly do: "done" };

export interface Reply {
  readonly say: string;
  readonly next: NextStep;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly refused?: true;
}

export const done = (say: string, details?: Reply["details"]): Reply =>
  details === undefined ? { say, next: { do: "done" } } : { say, next: { do: "done" }, details };

export const refused = (say: string): Reply => ({ say, next: { do: "done" }, refused: true });

export const ask = (say: string, question: string, then?: FollowUp): Reply => ({
  say,
  next: then === undefined ? { do: "ask_user", question } : { do: "ask_user", question, then },
});

const GAS_HEADROOM_PERCENT = 150n;
const gasLimit = (used: bigint): Hex => numberToHex((used * GAS_HEADROOM_PERCENT) / 100n);

export const send = (
  say: string,
  from: Address,
  calls: readonly (Call & { readonly gasUsed: bigint })[],
  then: FollowUp,
  options: { canBatch?: boolean; details?: Reply["details"] } = {}
): Reply => ({
  say,
  next: {
    do: "send_transactions",
    chainId: 8453,
    from,
    canBatch: options.canBatch ?? true,
    calls: calls.map((call) => ({ to: call.to, value: numberToHex(call.value ?? 0n), data: call.data, gas: gasLimit(call.gasUsed), what: call.what })),
    then,
  },
  ...(options.details === undefined ? {} : { details: options.details }),
});

const HOW: Record<NextStep["do"], string> = {
  send_transactions:
    "NEXT: have the user's own wallet send these calls on Base, in this order and exactly as given, waiting for each to confirm unless they go as one batch. Use each `gas` as the gas limit if the wallet lets you: a lower one can run out. Then call the tool in `then`.",
  sign_message:
    "NEXT: have the user's own wallet sign this exact text as a plain message (personal_sign). Then call the tool in `then` with the signature.",
  ask_user: "NEXT: ask the user this question and wait for a clear yes before going on.",
  call_tool: "NEXT: call the tool in `then`.",
  done: "NEXT: nothing. Tell the user the result in a sentence.",
};

export function render(reply: Reply): string {
  const parts = [reply.say, HOW[reply.next.do]];
  if (reply.next.do !== "done") parts.push(JSON.stringify(reply.next));
  if (reply.details !== undefined) parts.push(`Details: ${JSON.stringify(reply.details)}`);
  return parts.join("\n\n");
}
