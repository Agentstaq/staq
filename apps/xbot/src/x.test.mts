import test from "node:test";
import assert from "node:assert/strict";
import { createX, parseMentions, RateLimited } from "./x.mts";

const creds = { consumerKey: "ck", consumerSecret: "cs", token: "t", tokenSecret: "ts" };

/**
 * A stand-in for X's mentions endpoint: `pages` newest first, as X serves
 * them, each linked to the next by a pagination token. `limitOn` answers 429
 * once for the page with that token.
 */
function serve(pages: string[][], limitOn?: string) {
  const asked: (string | null)[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    const token = url.searchParams.get("pagination_token");
    asked.push(token);
    if (limitOn !== undefined && token === limitOn) {
      limitOn = undefined;
      return new Response("{}", { status: 429, headers: { "x-rate-limit-reset": String(Math.floor(Date.now() / 1000) + 60) } });
    }
    const index = token ? Number(token.slice(1)) : 0;
    const body = {
      data: pages[index]!.map((id) => ({ id, text: "@staq hi", author_id: "1" })),
      includes: { users: [{ id: "1", username: "ann", name: "Ann" }] },
      meta: index + 1 < pages.length ? { next_token: `p${index + 1}` } : {},
    };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return { asked, restore: () => void (globalThis.fetch = original) };
}

test("a backlog longer than one read is finished on the next read, never skipped", async () => {
  const x = serve([["15", "14"], ["13", "12"], ["11", "10"]]);
  try {
    const client = createX(creds);
    assert.deepEqual(await client.mentions("me", "9", 2), [], "nothing is handed back until the oldest page is read");
    const all = await client.mentions("me", "9", 2);
    assert.deepEqual(all.map((m) => m.id), ["10", "11", "12", "13", "14", "15"]);
    assert.deepEqual(x.asked, [null, "p1", "p2"], "the second read carried on from the third page");
  } finally {
    x.restore();
  }
});

test("a rate limit part way through keeps the pages already read", async () => {
  const x = serve([["15", "14"], ["13", "12"], ["11", "10"]], "p2");
  try {
    const client = createX(creds);
    await assert.rejects(client.mentions("me", "9"), RateLimited);
    const all = await client.mentions("me", "9");
    assert.deepEqual(all.map((m) => m.id), ["10", "11", "12", "13", "14", "15"]);
    assert.deepEqual(x.asked, [null, "p1", "p2", "p2"], "only the limited page is asked for again");
  } finally {
    x.restore();
  }
});

test("a read for a different cursor starts afresh", async () => {
  const x = serve([["15", "14"], ["13", "12"]]);
  try {
    const client = createX(creds);
    assert.deepEqual(await client.mentions("me", "9", 1), []);
    assert.deepEqual((await client.mentions("me", "13", 5)).map((m) => m.id), ["12", "13", "14", "15"]);
    assert.deepEqual(x.asked, [null, null, "p1"]);
  } finally {
    x.restore();
  }
});

test("the first start's read of recent mentions leaves no paged read behind", async () => {
  const x = serve([["15", "14"], ["13", "12"]]);
  try {
    const client = createX(creds);
    assert.deepEqual((await client.recentMentions("me")).map((m) => m.id), ["14", "15"]);
    assert.deepEqual((await client.mentions("me", "15")).map((m) => m.id), ["12", "13", "14", "15"]);
    assert.deepEqual(x.asked, [null, null, "p1"]);
  } finally {
    x.restore();
  }
});

test("a reply carries whose post it answers, even when X left the post out", () => {
  const [m] = parseMentions({
    data: [{ id: "1", text: "@staq gm", author_id: "2", in_reply_to_user_id: "9000", referenced_tweets: [{ type: "replied_to", id: "5" }] }],
    includes: { users: [{ id: "2", username: "fan", name: "Fan" }, { id: "9000", username: "staqxyz", name: "STAQ" }] },
  });
  assert.equal(m!.parent, undefined);
  assert.equal(m!.refKind, "replied_to");
  assert.deepEqual(m!.inReplyTo, { id: "9000", username: "staqxyz" });
});
