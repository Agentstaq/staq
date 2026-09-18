import { strict as assert } from "node:assert";
import { test } from "node:test";
import { encodeFunctionData, erc20Abi, getAddress, type Address } from "viem";
import { evaluatePolicy, type ReservePolicy, type TransactionRequest } from "./policy.ts";

const RESERVE = getAddress("0x1111111111111111111111111111111111111111");
const USER_WALLET = getAddress("0x2222222222222222222222222222222222222222");
const ATTACKER = getAddress("0x3333333333333333333333333333333333333333");
const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const VAULT = getAddress("0x4444444444444444444444444444444444444444");
const UNKNOWN_VAULT = getAddress("0x5555555555555555555555555555555555555555");

const policy: ReservePolicy = {
  reserve: RESERVE,
  claimRecipient: USER_WALLET,
  allowedTokens: [USDC],
  allowedVaults: [VAULT],
  maxPerTx: 1_000_000_000n, // 1,000 USDC
  maxPerDayUsdMicros: 5_000_000_000n,
};

const vaultAbi = [
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
    outputs: [{ name: "shares", type: "uint256" }],
  },
  {
    type: "function",
    name: "redeem",
    stateMutability: "nonpayable",
    inputs: [
      { name: "shares", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ name: "assets", type: "uint256" }],
  },
] as const;

const request = (to: Address, data: `0x${string}`, value = 0n): TransactionRequest => ({
  to,
  data,
  value,
});

const transfer = (to: Address, amount: bigint) =>
  encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });

test("a claim to the registered wallet is allowed", () => {
  const verdict = evaluatePolicy(request(USDC, transfer(USER_WALLET, 100_000_000n)), policy);
  assert.equal(verdict.allowed, true);
});

test("a transfer to any other address is refused", () => {
  const verdict = evaluatePolicy(request(USDC, transfer(ATTACKER, 100_000_000n)), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /not the registered wallet/);
});

test("a transfer over the per-transaction cap is refused", () => {
  const verdict = evaluatePolicy(request(USDC, transfer(USER_WALLET, 1_000_000_001n)), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /per-transaction cap/);
});

test("a call to a token that is not pinned is refused", () => {
  const notPinned = getAddress("0x6666666666666666666666666666666666666666");
  const verdict = evaluatePolicy(request(notPinned, transfer(USER_WALLET, 1n)), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /not a pinned token or vault/);
});

test("approving a pinned vault is allowed, approving anything else is not", () => {
  const good = encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [VAULT, 500_000_000n],
  });
  assert.equal(evaluatePolicy(request(USDC, good), policy).allowed, true);

  const bad = encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [ATTACKER, 500_000_000n],
  });
  const verdict = evaluatePolicy(request(USDC, bad), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /not a pinned vault/);
});

test("depositing into a pinned vault for the reserve is allowed", () => {
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: "deposit",
    args: [100_000_000n, RESERVE],
  });
  assert.equal(evaluatePolicy(request(VAULT, data), policy).allowed, true);
});

test("a deposit that credits someone else's shares is refused", () => {
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: "deposit",
    args: [100_000_000n, ATTACKER],
  });
  const verdict = evaluatePolicy(request(VAULT, data), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /receiver is not the reserve/);
});

test("a deposit into an unknown vault is refused even with correct arguments", () => {
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: "deposit",
    args: [100_000_000n, RESERVE],
  });
  const verdict = evaluatePolicy(request(UNKNOWN_VAULT, data), policy);
  assert.equal(verdict.allowed, false);
});

test("redeeming straight to an attacker is refused, not just the final transfer", () => {
  // The interesting attack: skip the transfer check by making the vault itself
  // pay the attacker during redemption.
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: "redeem",
    args: [100n, ATTACKER, RESERVE],
  });
  const verdict = evaluatePolicy(request(VAULT, data), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /receiver is not the reserve/);
});

test("redeeming someone else's shares is refused", () => {
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: "redeem",
    args: [100n, RESERVE, ATTACKER],
  });
  const verdict = evaluatePolicy(request(VAULT, data), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /owner is not the reserve/);
});

test("undecodable calldata is refused rather than passed through", () => {
  const verdict = evaluatePolicy(request(USDC, "0xdeadbeef"), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /undecodable/);
});

test("empty calldata to a pinned token is refused", () => {
  assert.equal(evaluatePolicy(request(USDC, "0x"), policy).allowed, false);
});

test("attaching native value is refused", () => {
  const verdict = evaluatePolicy(request(USDC, transfer(USER_WALLET, 1n), 1n), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /native value/);
});

test("transferFrom is not on the permitted list", () => {
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: "transferFrom",
    args: [RESERVE, ATTACKER, 100n],
  });
  const verdict = evaluatePolicy(request(USDC, data), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /not permitted/);
});
