import { strict as assert } from "node:assert";
import { test } from "node:test";
import { VAULT_ALLOWLIST, vaultForAsset, isAllowedVault } from "./vaults.ts";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const GAUNTLET_USDC_PRIME = "0xeE8F4eC5672F09119b96Ab6fB59C27E1b7e44b61";

test("the allowlist matches the ownerless registry deployed on chain", () => {
  assert.equal(VAULT_ALLOWLIST.length, 1);
  assert.equal(VAULT_ALLOWLIST[0]!.address, GAUNTLET_USDC_PRIME);
  assert.equal(VAULT_ALLOWLIST[0]!.chainId, 8453);
});

test("a vault is only offered once it has been verified on chain", () => {
  for (const vault of VAULT_ALLOWLIST) {
    assert.equal(vault.verified, true, `${vault.name} is pinned but unverified`);
  }
});

test("USDC resolves to the vault and an unpinned asset resolves to nothing", () => {
  assert.equal(vaultForAsset(USDC)?.address, GAUNTLET_USDC_PRIME);
  assert.equal(vaultForAsset("0x4200000000000000000000000000000000000006"), undefined);
});

test("only the pinned address is an allowed vault", () => {
  assert.equal(isAllowedVault(GAUNTLET_USDC_PRIME), true);
  assert.equal(isAllowedVault("0x1111111111111111111111111111111111111111"), false);
  assert.equal(isAllowedVault(GAUNTLET_USDC_PRIME, 1), false);
});
