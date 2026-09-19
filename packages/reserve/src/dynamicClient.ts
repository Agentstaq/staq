/**
 * Construction of Dynamic's SDK client.
 *
 * It lives here rather than in the API because this package is the one that
 * declares the SDK dependency, and because the signer modules deliberately
 * take an injected client: keeping the one `import` of the SDK in a single
 * file means a version change has one place to land.
 */

/** The slice of the SDK that STAQ uses. Narrow enough to fake in a test. */
export interface DynamicSigningClient {
  authenticateApiToken(token: string): Promise<unknown>;
  signTransaction(input: {
    walletMetadata: unknown;
    transaction: unknown;
    password?: string;
    externalServerKeyShares?: unknown;
  }): Promise<`0x${string}`>;
}

/**
 * The import is dynamic so a deployment that never signs does not pay to load
 * an SDK with native bindings, and so a missing optional dependency surfaces
 * as this error rather than a crash at module load.
 */
export async function createDynamicSigningClient(environmentId: string): Promise<DynamicSigningClient> {
  // The SDK's ESM type entry does not surface the class to a dynamic import,
  // so the shape is asserted here. This is the only untyped boundary, and
  // `DynamicSigningClient` above is what the rest of the code sees.
  type SdkModule = {
    DynamicEvmWalletClient: new (input: { environmentId: string }) => DynamicSigningClient;
  };

  let sdk: SdkModule;
  try {
    sdk = (await import("@dynamic-labs-wallet/node-evm")) as unknown as SdkModule;
  } catch {
    throw new Error("@dynamic-labs-wallet/node-evm is not installed, so the operator cannot sign");
  }

  if (typeof sdk.DynamicEvmWalletClient !== "function") {
    throw new Error("@dynamic-labs-wallet/node-evm did not export DynamicEvmWalletClient");
  }

  return new sdk.DynamicEvmWalletClient({ environmentId });
}
