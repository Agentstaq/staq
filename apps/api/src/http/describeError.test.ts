import { strict as assert } from "node:assert";
import { test } from "node:test";
import { describeError, redact } from "./describeError.ts";

test("provider URLs, and the keys in them, are removed", () => {
  const text = redact("HTTP request failed. URL: https://base-mainnet.example.com/v2/sk_live_abc123?key=zzz");
  assert.equal(text.includes("sk_live_abc123"), false);
  assert.equal(text.includes("zzz"), false);
  assert.match(text, /<url>/);
});

test("bearer tokens and key=value secrets are removed", () => {
  const text = redact('Authorization: Bearer eyJhbGciOi.payload.sig api_key="hunter2" token=abc');
  assert.equal(text.includes("eyJhbGciOi"), false);
  assert.equal(text.includes("hunter2"), false);
  assert.equal(text.includes("token=abc"), false);
});

test("the message survives, so the log says what failed", () => {
  const error = new Error("insufficient funds for gas * price + value");
  assert.deepEqual(describeError(error), {
    name: "Error",
    message: "insufficient funds for gas * price + value",
  });
});

test("viem-style shortMessage and cause are used, redacted", () => {
  const error = Object.assign(new Error("long message with https://rpc.example/KEY"), {
    shortMessage: "Execution reverted: VaultNotAllowed",
    cause: new Error("at https://rpc.example/KEY"),
  });
  const described = describeError(error);
  assert.equal(described.message, "Execution reverted: VaultNotAllowed");
  assert.equal(described.cause?.includes("KEY"), false);
});

test("key-length hex and long opaque blobs are removed, addresses are kept", () => {
  const key = "0x" + "a1".repeat(32);
  const blob = "QUJD".repeat(30);
  const address = "0x0ca390B983af5A898FC3B9c92Ac45D8b2416a133";
  const text = redact(`share ${key} blob ${blob} reserve ${address}`);
  assert.equal(text.includes("a1a1a1"), false);
  assert.equal(text.includes(blob), false);
  assert.equal(text.includes(address), true);
});

test("non-Error values are described without throwing", () => {
  assert.deepEqual(describeError("plain string"), { name: "string", message: "plain string" });
});
