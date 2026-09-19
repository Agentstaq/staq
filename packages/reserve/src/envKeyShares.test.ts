import { strict as assert } from "node:assert";
import { test } from "node:test";
import { EnvKeyShareStore } from "./envKeyShares.ts";

const RESERVE = "0xcD89609ce60DdF4f045CaEe0D53F99E1ccB320a2" as const;
const SHARES = '[{"secretShare":"aa"},{"secretShare":"bb"}]';

test("shares and password are returned for any reserve", async () => {
  // One operator serves every reserve, because StaqReserve.operator is
  // immutable in the implementation that every clone shares.
  const store = new EnvKeyShareStore({ sharesJson: SHARES, password: "pw" });

  const a = await store.get(RESERVE);
  const b = await store.get("0x1111111111111111111111111111111111111111");

  assert.deepEqual(a.externalServerKeyShares, b.externalServerKeyShares);
  assert.equal(a.password, "pw");
});

test("a password is omitted rather than sent as undefined", async () => {
  const store = new EnvKeyShareStore({ sharesJson: SHARES });
  const got = await store.get(RESERVE);
  assert.equal("password" in got, false);
});

test("malformed shares are refused at construction, not at signing time", () => {
  // Boot is the right place to fail: the alternative is a deployment that
  // looks healthy and then cannot move a deposit when one is finally due.
  assert.throws(() => new EnvKeyShareStore({ sharesJson: "not json" }), /not valid JSON/);
  assert.throws(() => new EnvKeyShareStore({ sharesJson: "[]" }), /non-empty/);
  assert.throws(() => new EnvKeyShareStore({ sharesJson: '{"a":1}' }), /non-empty/);
});

test("the error never echoes the key material", () => {
  const secret = '["super-secret-share-value"';
  try {
    new EnvKeyShareStore({ sharesJson: secret });
    assert.fail("should have thrown");
  } catch (error) {
    assert.equal((error as Error).message.includes("super-secret"), false);
  }
});
