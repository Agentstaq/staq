import { strict as assert } from "node:assert";
import { test } from "node:test";
import { EnvKeyShareStore } from "@staq/reserve";
import { DynamicOperatorSignerFactory } from "./dynamicFactory.ts";

const OPERATOR = "0xdDbCA1ff9Af92E154ad1D676Df8fdF10F319F6c1" as const;
const RESERVE = "0xcD89609ce60DdF4f045CaEe0D53F99E1ccB320a2" as const;

function makeFactory(client: {
  authenticateApiToken: (token: string) => Promise<unknown>;
  signTransaction: () => Promise<`0x${string}`>;
}) {
  return new DynamicOperatorSignerFactory({
    client,
    authToken: "token",
    walletMetadata: { accountAddress: OPERATOR },
    keyShares: new EnvKeyShareStore({ sharesJson: '[{"secretShare":"aa"}]' }),
    publicClient: {} as never,
    rpcUrl: "https://example.invalid",
  });
}

test("the signer acts as the operator, whichever reserve is asked for", async () => {
  const factory = makeFactory({
    authenticateApiToken: async () => undefined,
    signTransaction: async () => "0x00",
  });

  const signer = await factory.for(RESERVE);
  assert.equal(signer?.address, OPERATOR);
  assert.equal(signer?.custodyModel, "server_wallet");
  assert.equal(factory.operatorAddress, OPERATOR);
});

test("authentication happens once and is reused", async () => {
  let calls = 0;
  const factory = makeFactory({
    authenticateApiToken: async () => {
      calls += 1;
    },
    signTransaction: async () => "0x00",
  });

  await factory.for(RESERVE);
  await factory.for(RESERVE);
  await factory.for(RESERVE);
  assert.equal(calls, 1);
});

test("a failed authentication is retried rather than cached forever", async () => {
  // A transient outage at Dynamic should not disable yield until someone
  // notices and restarts the service.
  let calls = 0;
  const factory = makeFactory({
    authenticateApiToken: async () => {
      calls += 1;
      if (calls === 1) throw new Error("network");
      return undefined;
    },
    signTransaction: async () => "0x00",
  });

  await assert.rejects(() => factory.for(RESERVE));
  const signer = await factory.for(RESERVE);
  assert.equal(signer?.address, OPERATOR);
  assert.equal(calls, 2);
});
