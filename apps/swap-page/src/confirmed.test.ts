import { strict as assert } from "node:assert";
import { test } from "node:test";
import { confirmed, type Receipt } from "./confirmed.ts";

const reads = (...answers: (Receipt["status"] | "unreadable")[]) => {
  let asked = 0;
  return async (): Promise<Receipt> => {
    const status = answers[Math.min(asked++, answers.length - 1)]!;
    if (status === "unreadable") throw new Error("node is busy");
    return { status };
  };
};
const fastClock = () => {
  let time = 0;
  return { now: () => time, pause: async (ms: number) => void (time += ms) };
};

test("reads that fail along the way don't give up on a transaction that lands", async () => {
  assert.equal(await confirmed(reads("unreadable", "unreadable", "success"), "0x1", fastClock()), "success");
  assert.equal(await confirmed(reads("unreadable", "reverted"), "0x1", fastClock()), "reverted");
});

test("slow failing reads count towards the minute", async () => {
  const clock = fastClock();
  let reads = 0;
  const slow = async (): Promise<Receipt> => {
    reads += 1;
    await clock.pause(9_000);
    throw new Error("timeout");
  };
  assert.equal(await confirmed(slow, "0x1", clock), "unknown");
  assert.equal(reads, 6);
});

test("a transaction that never shows is unknown, not failed and not done", async () => {
  assert.equal(await confirmed(reads("unreadable"), "0x1", fastClock()), "unknown");
});
