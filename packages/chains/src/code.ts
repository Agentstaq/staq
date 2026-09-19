import type { Address } from "viem";

/**
 * Whether an address has contract code.
 *
 * A one-line question with a trap in it: viem's `getCode` returns `undefined`
 * for an address with no code, not `"0x"`, and different nodes have returned
 * both over the years. A check that tests only one of them reports the exact
 * opposite of the truth for the case that matters.
 *
 * It matters here because a STAQ reserve address exists before its contract
 * does, and a call to an address with no code succeeds and does nothing. So
 * this answer decides whether the service refuses a claim or hands back
 * calldata that silently moves no money. It lives in one place for that
 * reason: the first version of this check was written twice and the two copies
 * disagreed.
 */
export async function hasCode(
  client: { getCode: (args: { address: Address }) => Promise<`0x${string}` | undefined> },
  address: Address
): Promise<boolean> {
  const code = await client.getCode({ address });
  return code !== undefined && code !== "0x" && code.length > 2;
}
