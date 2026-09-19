import type { Address } from "viem";
import type { KeyShareStore } from "./signer.ts";

/**
 * Key shares held in the process environment.
 *
 * This is key material on the API server. Dynamic's `backUpToDynamic` option
 * makes the shares *recoverable*, not remote: signing still requires the
 * backend to pass `externalServerKeyShares`, so a deployment that signs has to
 * hold them. That was measured against the live SDK, not assumed.
 *
 * What it authorises is deliberately small. These shares belong to the
 * operator, and `StaqReserve` lets only `owner()` withdraw. Whoever holds them
 * can move a user's savings between that user's own reserve and the single
 * vault in an ownerless on-chain registry, and can do nothing else: no claim,
 * no recipient, no other vault. Compare that to a custody key, which is what
 * this would be if `claim` took a recipient.
 *
 * A secret manager is still the right home, which is why `KeyShareStore` is an
 * interface. Swap this for that implementation without touching the signer.
 */
export class EnvKeyShareStore implements KeyShareStore {
  private readonly shares: unknown;
  private readonly password?: string;

  constructor(input: { sharesJson: string; password?: string }) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(input.sharesJson);
    } catch {
      // Never echo the value: it is key material.
      throw new Error("operator key shares are not valid JSON");
    }

    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error("operator key shares must be a non-empty JSON array");
    }

    this.shares = parsed;
    if (input.password !== undefined) this.password = input.password;
  }

  /**
   * The reserve is ignored: there is one operator for every reserve, because
   * `StaqReserve.operator` is immutable in the implementation every clone
   * shares. The parameter stays for stores that are per-reserve.
   */
  async get(_reserve: Address): Promise<{ externalServerKeyShares: unknown; password?: string }> {
    return {
      externalServerKeyShares: this.shares,
      ...(this.password === undefined ? {} : { password: this.password }),
    };
  }
}
