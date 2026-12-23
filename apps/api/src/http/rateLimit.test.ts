import { strict as assert } from "node:assert";
import { test } from "node:test";
import { Hono } from "hono";
import { callerIpAndWallet, rateLimit } from "./rateLimit.ts";

const wallet = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

function app(perWallet: number, perIp: number) {
  const hono = new Hono();
  hono.use("/v1/*", rateLimit(perIp));
  hono.use("/v1/*", rateLimit(perWallet, callerIpAndWallet));
  hono.post("/v1/quotes", async (c) => c.json(await c.req.json()));
  hono.get("/v1/wallets/:addr/pending", (c) => c.json({}));
  const headers = { "cf-connecting-ip": "1.2.3.4", "content-type": "application/json" };
  return {
    quote: (n: number) =>
      hono.request("/v1/quotes", { method: "POST", headers, body: JSON.stringify({ wallet: wallet(n) }) }),
    pending: (n: number) => hono.request(`/v1/wallets/${wallet(n)}/pending`, { headers }),
  };
}

test("wallets behind one shared IP do not use up each other's requests", async () => {
  const api = app(2, 100);
  for (const n of [1, 1, 2, 2]) assert.equal((await api.quote(n)).status, 200);
  assert.equal((await api.quote(1)).status, 429);
  assert.equal((await api.quote(3)).status, 200);
});

test("a wallet's quotes and its other calls share one limit", async () => {
  const api = app(2, 100);
  assert.equal((await api.quote(1)).status, 200);
  assert.equal((await api.pending(1)).status, 200);
  assert.equal((await api.pending(1)).status, 429);
});

test("one IP still has a ceiling, however many wallets it names", async () => {
  const api = app(2, 3);
  for (const n of [1, 2, 3]) assert.equal((await api.quote(n)).status, 200);
  assert.equal((await api.quote(4)).status, 429);
});

test("the route still reads the body the limiter looked at", async () => {
  assert.deepEqual(await (await app(2, 3).quote(7)).json(), { wallet: wallet(7) });
});
