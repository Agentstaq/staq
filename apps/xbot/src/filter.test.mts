import { test } from "node:test";
import assert from "node:assert/strict";
import { handleList, ownWords, shouldAnswer, type Audience } from "./filter.mts";
import type { Mention } from "./x.mts";

const audience: Audience = {
  bot: { id: "b1", username: "agentSTAQ" },
  home: handleList("basedkabeer"),
  skip: handleList("@bankrbot, aero_agent"),
};

let n = 0;
function mention(username: string, text: string, parent?: { by: string; id?: string; kind?: string }): Mention {
  return {
    id: String(++n),
    text,
    author: { id: `u_${username}`, username, name: username, description: "", profileImageUrl: undefined, verified: false },
    ...(parent
      ? { parent: { id: "p", text: "", authorId: parent.id ?? `u_${parent.by}`, authorUsername: parent.by, authorName: parent.by, kind: parent.kind ?? "replied_to" } }
      : {}),
  };
}

const answers = (m: Mention) => shouldAnswer(m, audience).answer;

test("the handles X puts in front of a reply are not the commenter's own words", () => {
  assert.equal(ownWords("@basedkabeer @agentSTAQ Cooking what?"), "Cooking what?");
  assert.equal(ownWords("@agentSTAQ @agentSTAQ, you're checked in."), "you're checked in.");
  assert.equal(ownWords("can we bring @agentSTAQ to life"), "can we bring @agentSTAQ to life");
});

test("replies under the bot's own posts and the team's are answered, even when only tagged", () => {
  assert.ok(answers(mention("ekeson_wtb", "@basedkabeer @agentSTAQ Cooking what?", { by: "basedkabeer" })));
  assert.ok(answers(mention("kimcodeashian", "@BasedKabeer @agentSTAQ Can't wait", { by: "BasedKabeer" })));
  assert.ok(answers(mention("fan", "@agentSTAQ lets go", { by: "agentSTAQ", id: "b1" })));
});

test("a reply in someone else's thread where STAQ is only tagged is skipped", () => {
  const thanks = mention("web3hommie", "@realkaicrypto @AscendLaunch @agentSTAQ @frontrunvc Thanks for sharing", { by: "realkaicrypto" });
  assert.deepEqual(shouldAnswer(thanks, audience), { answer: false, reason: "only-tagged" });
  assert.ok(!answers(mention("basehip051", "@bankrbot @agentSTAQ @basedkabeer Ca", { by: "bankrbot" })));
});

test("a reply in someone else's thread is answered when its own words name STAQ or the Reserve", () => {
  assert.ok(answers(mention("dxfareedI", "@saltorious1 can we bring @agentSTAQ to life also?", { by: "saltorious1" })));
  assert.ok(answers(mention("justfocus672", "@dxfareedI @agentSTAQ whats agentstaq about brother", { by: "dxfareedI" })));
  assert.ok(answers(mention("TheEarlyEdge", "@x @agentSTAQ I'll keep an eye on Staq too", { by: "x" })));
  assert.ok(answers(mention("clement___10", "@dxfareedI @agentSTAQ Does the reserve earn yield", { by: "dxfareedI" })));
  // "staq" inside another word is not STAQ.
  assert.ok(!answers(mention("someone", "@x @agentSTAQ restaqing soon", { by: "x" })));
});

test("team accounts never get a pass: theirs are handed out by hand", () => {
  assert.deepEqual(shouldAnswer(mention("basedkabeer", "Follow @agentSTAQ"), audience), { answer: false, reason: "team" });
  assert.ok(!answers(mention("BasedKabeer", "@agentSTAQ we're live", { by: "agentSTAQ", id: "b1" })));
  assert.ok(!answers(mention("basedkabeer", "@x @agentSTAQ the reserve is live", { by: "x" })));
});

test("posts of their own and quotes that tag the bot are answered", () => {
  assert.ok(answers(mention("theweb3gidz", "happy birthday to the FOUNDER @agentSTAQ")));
  assert.ok(answers(mention("grace", "@agentSTAQ this one", { by: "cal", kind: "quoted" })));
});

test("accounts on the skip list are never answered, wherever they post", () => {
  assert.deepEqual(shouldAnswer(mention("bankrbot", "@dxfareedI @agentSTAQ tell me what agentstaq needs", { by: "dxfareedI" }), audience), {
    answer: false,
    reason: "skip-list",
  });
  assert.ok(!answers(mention("Aero_Agent", "@agentSTAQ you're checked in", { by: "agentSTAQ", id: "b1" })));
  assert.ok(!answers(mention("bankrbot", "hey @agentSTAQ")));
});

test("handle lists accept @, commas, spaces and any case", () => {
  assert.deepEqual([...handleList(" @BankrBot,aero_agent  foo ")], ["bankrbot", "aero_agent", "foo"]);
  assert.deepEqual([...handleList("")], []);
});

test("a reply whose parent X did not return is still a reply, and its own words decide", () => {
  const orphan = (text: string): Mention => ({ ...mention("someone", text), refKind: "replied_to" });
  assert.deepEqual(shouldAnswer(orphan("@listmaker @agentSTAQ thanks for the list!"), audience), { answer: false, reason: "only-tagged" });
  assert.ok(answers(orphan("@listmaker @agentSTAQ how do I turn STAQ on?")));
  // A quote of a post X did not return is still a post of its own.
  assert.ok(answers({ ...mention("someone", "@agentSTAQ look"), refKind: "quoted" }));
});

test("a reply to the bot's own post that X did not return is answered, from whose post it replies to", () => {
  const toBot: Mention = { ...mention("fan", "@agentSTAQ gm, in"), refKind: "replied_to", inReplyTo: { id: "b1", username: undefined } };
  assert.ok(answers(toBot));
  const toTeam: Mention = { ...mention("fan", "@BasedKabeer @agentSTAQ in"), refKind: "replied_to", inReplyTo: { id: "u9", username: "BasedKabeer" } };
  assert.ok(answers(toTeam));
  const toStranger: Mention = { ...mention("fan", "@stranger @agentSTAQ nice"), refKind: "replied_to", inReplyTo: { id: "u8", username: "stranger" } };
  assert.deepEqual(shouldAnswer(toStranger, audience), { answer: false, reason: "only-tagged" });
});
