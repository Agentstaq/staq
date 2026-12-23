import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { BUNDLE_PATH, bundle } from "../bundle.ts";

const site = new URL("../../frontend/site/", import.meta.url);

test("the published page script is built from this source (run pnpm --filter @staq/swap-page build)", async () => {
  assert.ok((await readFile(BUNDLE_PATH, "utf8")) === (await bundle()), "swap.js is out of date");
});

test("the page runs only its own scripts, and can't be framed or send data elsewhere", async () => {
  const headers = await readFile(new URL("_headers", site), "utf8");
  const policy = /\n\/swap\/\*\n(?:  .*\n)*?  Content-Security-Policy: (.*)\n/.exec(headers)?.[1] ?? "";
  for (const rule of ["default-src 'none'", "script-src 'self';", "frame-ancestors 'none'"]) assert.ok(policy.includes(rule), rule);
  assert.doesNotMatch(policy, /unsafe|\*/);
  const page = await readFile(new URL("swap/index.html", site), "utf8");
  assert.doesNotMatch(page, /<script(?![^>]*src="\/swap\/)| on[a-z]+="| style="/);
  const connects = /connect-src ([^;]*)/.exec(policy)![1]!.split(" ");
  const script = await readFile(BUNDLE_PATH, "utf8");
  for (const host of connects) assert.ok(script.includes(host), host);
});
