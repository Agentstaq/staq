import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Address, Hash, Hex } from "viem";
import { PolicyEnforcingSigner, type ActionLog, type ReserveSigner } from "./signer.ts";
import type { OperatorPolicy, TransactionRequest } from "./policy.ts";

const RESERVE = "0x1111111111111111111111111111111111111111" as Address;
const ACTION = ("0x" + "ab".repeat(32)) as Hex;
const TX = ("0x" + "cd".repeat(32)) as Hash;

const policy: OperatorPolicy = {
  reserve: RESERVE,
  allowedVaults: [],
  maxPerTx: 10n,
  maxPerDayUsdMicros: 1_000_000n,
};

const request: TransactionRequest = { to: RESERVE, data: "0x", value: 0n };

function harness(send: () => Promise<Hash>) {
  const calls: string[] = [];
  const log: ActionLog = {
    claim: async () => (calls.push("claim"), true),
    complete: async () => void calls.push("complete"),
    fail: async () => void calls.push("fail"),
    spentTodayUsdMicros: async () => 0n,
  };
  const inner: ReserveSigner = { address: RESERVE, custodyModel: "delegated", sendTransaction: send };
  const signer = new PolicyEnforcingSigner({
    inner,
    policy,
    log,
    evaluate: () => ({ allowed: true, summary: "ok" }),
  });
  return { signer, calls };
}

test("a send that throws marks the action failed and rethrows the original error", async () => {
  const boom = new Error("rpc down");
  const { signer, calls } = harness(async () => {
    throw boom;
  });

  await assert.rejects(signer.send(ACTION, request, 1n), (error) => error === boom);
  assert.deepEqual(calls, ["claim", "fail"]);
});

test("a successful send is completed, not failed", async () => {
  const { signer, calls } = harness(async () => TX);

  const result = await signer.send(ACTION, request, 1n);
  assert.equal(result.txHash, TX);
  assert.deepEqual(calls, ["claim", "complete"]);
});

test("a failing fail() does not hide the original error", async () => {
  const boom = new Error("signer refused");
  const calls: string[] = [];
  const signer = new PolicyEnforcingSigner({
    inner: {
      address: RESERVE,
      custodyModel: "delegated",
      sendTransaction: async () => {
        throw boom;
      },
    },
    policy,
    log: {
      claim: async () => true,
      complete: async () => void calls.push("complete"),
      fail: async () => {
        throw new Error("db down");
      },
      spentTodayUsdMicros: async () => 0n,
    },
    evaluate: () => ({ allowed: true, summary: "ok" }),
  });

  await assert.rejects(signer.send(ACTION, request, 1n), (error) => error === boom);
  assert.deepEqual(calls, []);
});
