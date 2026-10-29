import test from "node:test";
import assert from "node:assert/strict";
import { avatarSrc, noteHtml, saveRuleFrom, sinceLabel } from "./card.mts";
import { compareIds, isVerified, largeAvatar } from "./x.mts";

test("the save rule comes from the comment, else 10", () => {
  assert.equal(saveRuleFrom("save 20% pls"), 20);
  assert.equal(saveRuleFrom("i want 5 %"), 5);
  assert.equal(saveRuleFrom("based"), 10);
});

test("only rates STAQ accepts count: whole percentages from 1 to 50", () => {
  assert.equal(saveRuleFrom("save 1%"), 1);
  assert.equal(saveRuleFrom("save 50%"), 50);
  assert.equal(saveRuleFrom("save 51%"), 10);
  assert.equal(saveRuleFrom("save 100% of everything"), 10);
  assert.equal(saveRuleFrom("0% or 500%"), 10);
  assert.equal(saveRuleFrom("save 2.5%"), 10);
  assert.equal(saveRuleFrom("save 12,5%"), 10);
  assert.equal(saveRuleFrom("100% based, save 20% for me"), 20);
});

test("since reads like the reference card", () => {
  assert.equal(sinceLabel(new Date("2026-10-13T12:00:00Z")), "OCT '26");
  assert.equal(sinceLabel(new Date("2027-01-01T00:00:00Z")), "JAN '27");
});

test("the note matches the reference card's wording", () => {
  assert.equal(
    noteHtml(10),
    "<b>Install STAQ in Bankr</b> to save 10% of every trade into your own non-custodial Reserve, where it can earn yield on Morpho."
  );
});

test("a missing or broken profile picture becomes the STAQ logo", async () => {
  const logo = await avatarSrc(undefined);
  assert.match(logo, /^data:image\/jpeg;base64,/);
  const notFound = (async () => new Response("nope", { status: 404 })) as typeof fetch;
  assert.equal(await avatarSrc("https://pbs.twimg.com/x.jpg", notFound), logo);
  const html = (async () => new Response("<html>", { headers: { "content-type": "text/html" } })) as typeof fetch;
  assert.equal(await avatarSrc("https://pbs.twimg.com/x.jpg", html), logo);
  const down = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  assert.equal(await avatarSrc("https://pbs.twimg.com/x.jpg", down), logo);
});

test("a real profile picture is embedded as it is", async () => {
  const png = (async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } })) as typeof fetch;
  assert.equal(await avatarSrc("https://pbs.twimg.com/x.png", png), "data:image/png;base64,AQID");
  assert.equal(await avatarSrc("file:///tmp/a.jpg"), "file:///tmp/a.jpg");
});

test("tweet ids order by length, then digits", () => {
  assert.ok(compareIds("999", "1000") < 0);
  assert.ok(compareIds("2110135201896579113", "2110135201896579112") > 0);
});

test("any kind of X verification counts, and nothing else", () => {
  assert.equal(isVerified({ verified: true }), true);
  assert.equal(isVerified({ verified: false, verified_type: "blue" }), true);
  assert.equal(isVerified({ verified_type: "business" }), true);
  assert.equal(isVerified({ verified_type: "government" }), true);
  assert.equal(isVerified({ verified: false, verified_type: "none" }), false);
  assert.equal(isVerified({}), false);
});

test("profile pictures are fetched at 400x400", () => {
  assert.equal(
    largeAvatar("https://pbs.twimg.com/profile_images/1/abc_normal.jpg"),
    "https://pbs.twimg.com/profile_images/1/abc_400x400.jpg"
  );
  assert.equal(largeAvatar(undefined), undefined);
});
