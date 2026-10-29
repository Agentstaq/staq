import test from "node:test";
import assert from "node:assert/strict";
import { noteHtml, saveRuleFrom, sinceLabel } from "./card.mts";
import { compareIds, isVerified, largeAvatar } from "./x.mts";

test("the save rule comes from the comment, else 10", () => {
  assert.equal(saveRuleFrom("save 20% pls"), 20);
  assert.equal(saveRuleFrom("i want 5 %"), 5);
  assert.equal(saveRuleFrom("based"), 10);
  assert.equal(saveRuleFrom("0% or 500%"), 10);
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
