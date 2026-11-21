import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { getAddress, type Address, type Hex } from "viem";
import { isSkip, type Skip } from "@staq/core";
import { BANKR_INDEX } from "./addresses.ts";
import { CREATE_INDEX_SELECTOR, launchSaltsIn, readIndexLaunch, type IndexLaunchClient } from "./indexLaunch.ts";

const fixture = JSON.parse(readFileSync(new URL("./index-launch.fixture.json", import.meta.url), "utf8"));
const MAG7: Address = getAddress(fixture.index);
const LAUNCHER: Address = getAddress(fixture.launcher);

function chain(options: { logs?: unknown[]; predicts?: (launcher: Address, salt: Hex) => Address } = {}) {
  const asked: [Address, Hex][] = [];
  const client = {
    getTransactionReceipt: async () => ({ logs: options.logs ?? [{ ...fixture.indexCreatedLog, blockNumber: 1n, logIndex: 0 }] }),
    getTransaction: async () => ({ input: fixture.input }),
    readContract: async ({ args }: { args: [Address, Hex] }) => {
      asked.push(args);
      return (options.predicts ?? ((launcher, salt) => (launcher === LAUNCHER && salt === fixture.salt ? MAG7 : BANKR_INDEX.hook)))(...args);
    },
  } as unknown as IndexLaunchClient;
  return { client, asked };
}

test("the createIndex call is found inside a smart-account launch, and its salt read out", () => {
  assert.equal(CREATE_INDEX_SELECTOR, "0x0051b3e7");
  assert.ok(fixture.input.startsWith("0x765e827f"), "MAG7 was launched through the ERC-4337 EntryPoint's handleOps");
  assert.deepEqual(launchSaltsIn(fixture.input), [fixture.salt]);
  assert.deepEqual(launchSaltsIn("0x765e827f"), []);
});

test("MAG7's real launch gives its index, its launcher and the salt the factory confirms", async () => {
  const { client, asked } = chain();
  assert.deepEqual(await readIndexLaunch(client, fixture.launchTx), { index: MAG7, launcher: LAUNCHER, salt: fixture.salt });
  assert.deepEqual(asked, [[LAUNCHER, fixture.salt]]);
});

test("a transaction that launched nothing, or whose salt the factory does not confirm, gives no launch", async () => {
  const nothing = (await readIndexLaunch(chain({ logs: [] }).client, fixture.launchTx)) as Skip;
  assert.equal(nothing.detail, "this transaction launched no index from Bankr's factory");
  const unconfirmed = await readIndexLaunch(chain({ predicts: () => BANKR_INDEX.hook }).client, fixture.launchTx);
  assert.ok(isSkip(unconfirmed));
});
