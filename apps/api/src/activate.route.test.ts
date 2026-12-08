import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Address } from "viem";
import type { BaseAdapter } from "@staq/chains";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import type { Repos } from "./db/repos.ts";
import type { ReserveService } from "./reserve/service.ts";

const WALLET = "0x1ea734b20f7d0474b95f802c7ffa182b51a7c149";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

function activateApp() {
  const asked: { wallet: Address; token: Address }[] = [];
  const reserveService = {
    prepareActivation: async (input: { wallet: Address; token: Address }) => {
      asked.push(input);
      return { reserve: "0x7BbDB8b7741B921f6913Ff1969e0518FF9f6044B", steps: [] };
    },
  } as unknown as ReserveService;
  const config = loadConfig({
    DATABASE_URL: "postgres://localhost/staq",
    BASE_RPC_PRIMARY: "https://example.invalid/a",
    BASE_RPC_FALLBACK: "https://example.invalid/b",
  } as NodeJS.ProcessEnv);
  const app = createApp({ config, adapter: { chainId: 8453, hub: USDC } as unknown as BaseAdapter, repos: {} as Repos, reserveService });
  const activate = async (wallet: string, body?: unknown) => {
    const response = await app.request(`/v1/wallets/${wallet}/activate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as { error?: string; detail?: string; decision?: string } };
  };
  return { activate, asked };
}

test("an address is accepted in any letter case, because agents retype them", async () => {
  const { activate, asked } = activateApp();
  for (const [wallet, token] of [
    [WALLET.toUpperCase().replace("0X", "0x"), USDC],
    ["0x1EA734b20f7d0474b95f802c7ffa182b51a7c149", "0x833589FCD6eDb6E08f4c7C32D4f71b54bdA02913"],
    [WALLET, USDC.toLowerCase()],
  ]) {
    const { status, body } = await activate(wallet!, { token });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.decision, "execute");
  }
  assert.ok(asked.every((a) => a.wallet.toLowerCase() === WALLET));
  assert.ok(asked.every((a) => a.token === USDC));
});

test("a refused request says exactly what to fix", async () => {
  const { activate } = activateApp();
  const extra = await activate(WALLET, { token: USDC, budget: "300" });
  assert.equal(extra.status, 400);
  assert.equal(extra.body.error, "invalid_request");
  assert.match(extra.body.detail ?? "", /unknown field budget/);

  const empty = await activate(WALLET);
  assert.match(empty.body.detail ?? "", /token is missing/);

  const symbol = await activate(WALLET, { token: "USDC" });
  assert.match(symbol.body.detail ?? "", /token: not a 0x address/);

  const wallet = await activate("0xnot-a-wallet", { token: USDC });
  assert.match(wallet.body.detail ?? "", /wallet in the URL is not a 0x address/);
});
