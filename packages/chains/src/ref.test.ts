import { strict as assert } from "node:assert";
import { test } from "node:test";
import { computeRef, computeActivationRef } from "./ref.ts";

const WALLET = "0xee478415cc7a4576E6E03150223044127Eb4D6B2" as const;

test("an activation ref is deterministic per owner and chain", () => {
  assert.equal(computeActivationRef(8453, WALLET), computeActivationRef(8453, WALLET));
  assert.notEqual(computeActivationRef(8453, WALLET), computeActivationRef(1, WALLET));
  assert.notEqual(
    computeActivationRef(8453, WALLET),
    computeActivationRef(8453, "0x1111111111111111111111111111111111111111")
  );
});

test("an activation ref can never be a save ref", () => {
  // The hub records refUsed[owner][ref]. If an activation spent the ref of a
  // real save, that save would be refused later as a replay and the money
  // would simply not be saved.
  const activation = computeActivationRef(8453, WALLET);
  const asTxHash = `0x${"ab".repeat(32)}` as const;
  assert.notEqual(activation, computeRef(8453, asTxHash));
  // Same bytes fed to the save derivation must not land on it either.
  assert.notEqual(activation, computeRef(8453, activation));
});
