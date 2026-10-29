import test from "node:test";
import assert from "node:assert/strict";
import { closestExamples, createWriter, loadExamples, loadPrompt, ruleViolation } from "./writer.mts";

const examples = await loadExamples("4.2%");

test("the handoff's 300 examples load", () => {
  assert.equal(examples.length, 300);
});

test("closest examples come from the matching category first", () => {
  const picked = closestExamples(examples, "wen airdrop?");
  assert.equal(picked.length, 20);
  assert.ok(["wen", "airdrop_freebies"].includes(picked[0]!.category));
});

test("a comment matching nothing gets one example per category", () => {
  const picked = closestExamples(examples, "zzzz qqqq");
  assert.equal(picked.length, 20);
  assert.equal(new Set(picked.map((e) => e.category)).size, 20);
});

test("the prompt's hard rules are enforced", () => {
  const ok = "10% of every trade quietly stacking on Base.";
  assert.equal(ruleViolation(ok, "based"), undefined);
  assert.equal(ruleViolation("x".repeat(201), "based"), "too long");
  assert.equal(ruleViolation("you're pass #0021", "based"), "hashtag or pass number");
  assert.equal(ruleViolation("see https://staq.xyz", "based"), "link");
  assert.equal(ruleViolation("guaranteed yield", "based"), "promises returns");
  assert.equal(ruleViolation("variable, not guaranteed", "based"), undefined);
  assert.equal(ruleViolation("around {apy} APY", "based"), "unfilled placeholder");
  assert.equal(ruleViolation("meet your agent", "based"), "claims to deploy an agent");
  assert.equal(ruleViolation("stacking 🚀", "based"), "emoji they did not use");
  assert.equal(ruleViolation("stacking 🚀", "lfg 🚀"), undefined);
  assert.equal(ruleViolation("@someone hi", "based"), "starts with a handle");
  assert.equal(ruleViolation("stacking on Base — quietly", "based"), "em dash");
  assert.equal(ruleViolation("stacking on Base – quietly", "based"), "em dash");
  assert.equal(ruleViolation("stacking on Base -- quietly", "based"), "em dash");
  assert.equal(ruleViolation("non-custodial, on-chain", "based"), undefined);
  assert.equal(ruleViolation("Great question! STAQ saves 10%.", "how"), "sounds like AI");
  assert.equal(ruleViolation("it's not just saving, it's a lifestyle", "based"), "sounds like AI");
  assert.equal(ruleViolation("unlock your savings journey", "based"), "sounds like AI");
  assert.equal(ruleViolation("leverage the trade, protect the Reserve.", "lev"), undefined);
});

test("every vetted example passes the same rules, so the fallback is always postable", () => {
  for (const e of examples) assert.equal(ruleViolation(e.reply, e.comment), undefined, e.reply);
});

test("without an API key the writer answers from the examples", async () => {
  const writer = createWriter({ system: await loadPrompt("4%"), examples, model: "unused", client: undefined });
  const reply = await writer.write({ comment: "so based", displayName: "x", bio: "" });
  assert.equal(reply.source, "example");
  assert.ok(examples.some((e) => e.reply === reply.text));
});

test("the APY is filled into the examples that quote it", () => {
  const quoting = examples.filter((e) => e.reply.includes("4.2%"));
  assert.equal(quoting.length, 4);
  assert.ok(examples.every((e) => !e.reply.includes("{")));
});

test("the APY is filled into the prompt", async () => {
  const prompt = await loadPrompt("4.2%");
  assert.match(prompt, /around 4\.2% APY/);
  assert.doesNotMatch(prompt, /\{apy\}/);
});
