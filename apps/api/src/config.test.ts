import { strict as assert } from "node:assert";
import { test } from "node:test";
import { loadConfig, publicConfig, usdToMicros } from "./config.ts";

const base = {
  DATABASE_URL: "postgres://localhost/staq",
  BASE_RPC_PRIMARY: "https://example.invalid/a",
  BASE_RPC_FALLBACK: "https://example.invalid/b",
};

test("dollar amounts convert to micros exactly, with no float in the path", () => {
  assert.equal(usdToMicros("1000"), 1_000_000_000n);
  assert.equal(usdToMicros("0.01"), 10_000n);
  assert.equal(usdToMicros("12.50"), 12_500_000n);
  // The case a float gets wrong: 1000.10 * 1e6 is 1000099999.9999999 in floats.
  assert.equal(usdToMicros("1000.10"), 1_000_100_000n);
  assert.equal(usdToMicros("0.000001"), 1n);
});

test("a malformed cap is refused rather than silently coerced", () => {
  assert.throws(() => loadConfig({ ...base, MAX_PER_TX_USD: "1e3" } as NodeJS.ProcessEnv));
  assert.throws(() => loadConfig({ ...base, MAX_PER_TX_USD: "-5" } as NodeJS.ProcessEnv));
  assert.throws(() => loadConfig({ ...base, MAX_PER_TX_USD: "abc" } as NodeJS.ProcessEnv));
});

test("blank optional values are treated as absent, not as invalid", () => {
  // A .env copied from .env.example has empty optional keys. Refusing to boot
  // on those made the example file unusable.
  const config = loadConfig({
    ...base,
    DYNAMIC_ENVIRONMENT_ID: "",
    DYNAMIC_AUTH_TOKEN: "   ",
  } as NodeJS.ProcessEnv);

  assert.equal(config.canSign, false);
});

test("the index address is checksummed when set, and absent when blank", () => {
  const set = loadConfig({
    ...base,
    STAQ_INDEX_ADDRESS: "0x498581ff718922c3f8e6a244956af099b2652b2b",
  } as NodeJS.ProcessEnv);
  assert.equal(set.indexAddress, "0x498581fF718922c3f8e6A244956aF099B2652b2b");

  const blank = loadConfig({ ...base, STAQ_INDEX_ADDRESS: "" } as NodeJS.ProcessEnv);
  assert.equal("indexAddress" in blank, false);

  assert.throws(() => loadConfig({ ...base, STAQ_INDEX_ADDRESS: "MAG7" } as NodeJS.ProcessEnv));
});

test("the index's launch salt is a 32-byte hex value, lowercased when set, and absent when blank", () => {
  const salt = "0x01A4AD621911CA1C49DADAE9D77EC1FE5FD0EADA3671EBAD0AA27B75FDAF4E34";
  assert.equal(loadConfig({ ...base, STAQ_INDEX_SALT: salt } as NodeJS.ProcessEnv).indexSalt, salt.toLowerCase());
  assert.equal(loadConfig({ ...base, STAQ_INDEX_SALT: "" } as NodeJS.ProcessEnv).indexSalt, undefined);
  assert.throws(() => loadConfig({ ...base, STAQ_INDEX_SALT: "0x01a4" } as NodeJS.ProcessEnv));
});

test("a custodial reserve is refused in production without an explicit acknowledgement", () => {
  assert.throws(
    () =>
      loadConfig({
        ...base,
        NODE_ENV: "production",
        RESERVE_CUSTODY: "server_wallet",
      } as NodeJS.ProcessEnv),
    /ACKNOWLEDGE_CUSTODIAL_RESERVES/
  );

  // Deliberate is allowed; accidental is not.
  const acknowledged = loadConfig({
    ...base,
    NODE_ENV: "production",
    RESERVE_CUSTODY: "server_wallet",
    ACKNOWLEDGE_CUSTODIAL_RESERVES: "true",
  } as NodeJS.ProcessEnv);
  assert.equal(acknowledged.env.RESERVE_CUSTODY, "server_wallet");
});

test("configuration errors name the field, never the value", () => {
  // An error that echoes the value prints the secret into the logs.
  const secret = "postgres://user:hunter2@db.internal/staq";
  try {
    loadConfig({ ...base, DATABASE_URL: secret, BASE_RPC_PRIMARY: "not-a-url" } as NodeJS.ProcessEnv);
    assert.fail("expected a configuration error");
  } catch (error) {
    const message = (error as Error).message;
    assert.match(message, /BASE_RPC_PRIMARY/);
    assert.ok(!message.includes("hunter2"), "the error leaked a secret");
  }
});

test("the public config exposes limits and no secrets", () => {
  // `/v1/health` echoes publicConfig(). Anything that leaks here is published
  // to every unauthenticated caller, so the test is over the serialised output
  // rather than over the fields we remembered to exclude.
  const config = loadConfig({
    ...base,
    DATABASE_URL: "postgres://user:hunter2@db.internal/staq",
    DYNAMIC_AUTH_TOKEN: "super-secret-token",
    DYNAMIC_ENVIRONMENT_ID: "env-id",
    DYNAMIC_OPERATOR_WALLET: '{"accountAddress":"0xdDbCA1ff9Af92E154ad1D676Df8fdF10F319F6c1"}',
    DYNAMIC_OPERATOR_KEY_SHARES: '[{"secretShare":"super-secret-share"}]',
  } as NodeJS.ProcessEnv);

  const published = JSON.stringify(publicConfig(config));

  for (const secret of [
    "hunter2",
    "super-secret-token",
    "env-id",
    "db.internal",
    "super-secret-share",
  ]) {
    assert.ok(!published.includes(secret), `publicConfig leaked ${secret}`);
  }

  // It still says the useful things.
  assert.match(published, /maxPerTxUsdMicros/);
  assert.match(published, /custodyModel/);
  assert.equal(config.canSign, true);
});

test("credentials without an operator wallet do not count as being able to sign", () => {
  // Measured against the live SDK: signing needs the key shares passed in, so
  // an environment id and a token alone move nothing. Reporting
  // `signingAvailable: true` there would be a lie a user only discovers when
  // their deposit silently never happens.
  const config = loadConfig({
    ...base,
    DYNAMIC_AUTH_TOKEN: "token",
    DYNAMIC_ENVIRONMENT_ID: "env-id",
  } as NodeJS.ProcessEnv);

  assert.equal(config.canSign, false);
});

test("an operator wallet without credentials does not count either", () => {
  const config = loadConfig({
    ...base,
    DYNAMIC_OPERATOR_WALLET: '{"accountAddress":"0xdDbCA1ff9Af92E154ad1D676Df8fdF10F319F6c1"}',
    DYNAMIC_OPERATOR_KEY_SHARES: '[{"secretShare":"aa"}]',
  } as NodeJS.ProcessEnv);

  assert.equal(config.canSign, false);
});

test("CORS origins default to none, so no browser origin is allowed", () => {
  const config = loadConfig(base as NodeJS.ProcessEnv);
  assert.deepEqual(config.env.CORS_ORIGINS, []);
});

test("CORS origins are split, trimmed and emptied entries dropped", () => {
  const config = loadConfig({
    ...base,
    CORS_ORIGINS: "https://agentstaq.xyz, https://www.agentstaq.xyz ,",
  } as NodeJS.ProcessEnv);
  assert.deepEqual(config.env.CORS_ORIGINS, [
    "https://agentstaq.xyz",
    "https://www.agentstaq.xyz",
  ]);
});

test("a wildcard CORS origin is refused at boot, not silently honoured", () => {
  // Any page on the internet could otherwise script a visitor's browser into
  // calling this API. The refusal has to happen here, where it is visible.
  assert.throws(() => loadConfig({ ...base, CORS_ORIGINS: "*" } as NodeJS.ProcessEnv));
  assert.throws(() =>
    loadConfig({ ...base, CORS_ORIGINS: "https://agentstaq.xyz,*" } as NodeJS.ProcessEnv)
  );
});

test("the yield threshold is configurable and parsed without a float", () => {
  const dflt = loadConfig(base as NodeJS.ProcessEnv);
  assert.equal(dflt.yieldMinIdleUsdMicros, 25_000_000n);

  const low = loadConfig({ ...base, YIELD_MIN_IDLE_USD: "0.10" } as NodeJS.ProcessEnv);
  assert.equal(low.yieldMinIdleUsdMicros, 100_000n);
});
