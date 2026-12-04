import test from "node:test";
import assert from "node:assert/strict";
import { lookupBankrWallet } from "./bankr.ts";

const address = "0x1234567890123456789012345678901234567890";

function replaceFetch(implementation: typeof fetch) {
  const original = globalThis.fetch;
  globalThis.fetch = implementation;
  return () => {
    globalThis.fetch = original;
  };
}

test("resolves an X username to its Base Bankr wallet", async () => {
  let requested: URL | undefined;
  const restore = replaceFetch((async (input: string | URL | Request) => {
    requested = new URL(String(input));
    return Response.json({ resolved: true, address });
  }) as typeof fetch);
  try {
    assert.deepEqual(await lookupBankrWallet("@alice"), { status: "found", address });
    assert.equal(requested?.origin, "https://api.bankr.bot");
    assert.equal(requested?.pathname, "/addresses/resolve");
    assert.equal(requested?.searchParams.get("value"), "alice");
    assert.equal(requested?.searchParams.get("type"), "twitter");
    assert.equal(requested?.searchParams.get("chain"), "base");
  } finally {
    restore();
  }
});

test("reports an account with no resolved Bankr wallet", async () => {
  const restore = replaceFetch((async () => Response.json({ resolved: false })) as typeof fetch);
  try {
    assert.deepEqual(await lookupBankrWallet("alice"), { status: "not_found" });
  } finally {
    restore();
  }
});

test("rejects a malformed wallet address", async () => {
  const restore = replaceFetch((async () => Response.json({ resolved: true, address: "0x123" })) as typeof fetch);
  try {
    assert.deepEqual(await lookupBankrWallet("alice"), { status: "error" });
  } finally {
    restore();
  }
});

test("records HTTP and transport failures without throwing", async () => {
  const restore = replaceFetch((async () => new Response("unavailable", { status: 503 })) as typeof fetch);
  try {
    assert.deepEqual(await lookupBankrWallet("alice"), { status: "error" });
  } finally {
    restore();
  }

  const restoreRejected = replaceFetch((async () => {
    throw new Error("offline");
  }) as typeof fetch);
  try {
    assert.deepEqual(await lookupBankrWallet("alice"), { status: "error" });
  } finally {
    restoreRejected();
  }
});
