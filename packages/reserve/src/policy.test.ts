import { strict as assert } from "node:assert";
import { test } from "node:test";
import { encodeFunctionData, erc20Abi, getAddress, type Address, type Hex } from "viem";
import { evaluatePolicy, type OperatorPolicy, type TransactionRequest } from "./policy.ts";

const RESERVE = getAddress("0x1111111111111111111111111111111111111111");
const OTHER_RESERVE = getAddress("0x9999999999999999999999999999999999999999");
const ATTACKER = getAddress("0x3333333333333333333333333333333333333333");
const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const VAULT = getAddress("0x4444444444444444444444444444444444444444");
const UNKNOWN_VAULT = getAddress("0x5555555555555555555555555555555555555555");

const policy: OperatorPolicy = {
  reserve: RESERVE,
  allowedVaults: [VAULT],
  maxPerTx: 1_000_000_000n, // 1,000 USDC
  maxPerDayUsdMicros: 5_000_000_000n,
};

const reserveAbi = [
  {
    type: "function",
    name: "investInVault",
    stateMutability: "nonpayable",
    inputs: [
      { name: "vault", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "redeemFromVault",
    stateMutability: "nonpayable",
    inputs: [
      { name: "vault", type: "address" },
      { name: "shares", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "claim",
    stateMutability: "nonpayable",
    inputs: [
      { name: "token", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

const request = (to: Address, data: Hex, value = 0n): TransactionRequest => ({ to, data, value });

const invest = (vault: Address, amount: bigint) =>
  encodeFunctionData({ abi: reserveAbi, functionName: "investInVault", args: [vault, amount] });

test("depositing into an allowlisted vault is allowed", () => {
  const verdict = evaluatePolicy(request(RESERVE, invest(VAULT, 100_000_000n)), policy);
  assert.equal(verdict.allowed, true);
});

test("redeeming from an allowlisted vault is allowed", () => {
  const data = encodeFunctionData({
    abi: reserveAbi,
    functionName: "redeemFromVault",
    args: [VAULT, 500n],
  });
  assert.equal(evaluatePolicy(request(RESERVE, data), policy).allowed, true);
});

test("a vault outside the allowlist is refused", () => {
  const verdict = evaluatePolicy(request(RESERVE, invest(UNKNOWN_VAULT, 100_000_000n)), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /not on the allowlist/);
});

test("another user's reserve is refused, even with a valid deposit", () => {
  // The operator is shared across users, so targeting the wrong reserve is the
  // mistake most worth catching before it costs gas.
  const verdict = evaluatePolicy(request(OTHER_RESERVE, invest(VAULT, 1n)), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /not the user's reserve/);
});

test("the operator cannot sign a claim, even against the right reserve", () => {
  // The contract already refuses this. The policy refuses it too, so a backend
  // that has been talked into trying fails before it spends gas finding out.
  const data = encodeFunctionData({
    abi: reserveAbi,
    functionName: "claim",
    args: [USDC, 100_000_000n],
  });
  const verdict = evaluatePolicy(request(RESERVE, data), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /non-yield calldata/);
});

test("a plain token transfer is not a yield action", () => {
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: "transfer",
    args: [ATTACKER, 100_000_000n],
  });
  assert.equal(evaluatePolicy(request(RESERVE, data), policy).allowed, false);
});

test("a deposit over the per-transaction cap is refused", () => {
  const verdict = evaluatePolicy(request(RESERVE, invest(VAULT, 1_000_000_001n)), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /per-transaction cap/);
});

test("a zero amount is refused", () => {
  assert.equal(evaluatePolicy(request(RESERVE, invest(VAULT, 0n)), policy).allowed, false);
});

test("undecodable calldata is refused rather than passed through", () => {
  assert.equal(evaluatePolicy(request(RESERVE, "0xdeadbeef"), policy).allowed, false);
});

test("empty calldata is refused", () => {
  assert.equal(evaluatePolicy(request(RESERVE, "0x"), policy).allowed, false);
});

test("attaching native value is refused", () => {
  const verdict = evaluatePolicy(request(RESERVE, invest(VAULT, 1n), 1n), policy);
  assert.equal(verdict.allowed, false);
  assert.match((verdict as { violation: string }).violation, /native value/);
});
