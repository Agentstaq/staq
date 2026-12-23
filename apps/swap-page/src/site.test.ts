import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { BUNDLE_PATH, bundle } from "../bundle.ts";
import { RELEASE, SITE, publish, replaceRules } from "../publish.ts";

const read = (path: string, from: URL): Promise<string> => readFile(new URL(path, from), "utf8");

test("the page script is built from this source (run pnpm --filter @staq/swap-page build)", async () => {
  assert.ok((await readFile(BUNDLE_PATH, "utf8")) === (await bundle()), "swap.js is out of date");
});

test("the page runs only its own scripts, and can't be framed or send data elsewhere", async () => {
  const policy = /Content-Security-Policy: (.*)/.exec(await read("_headers", RELEASE))?.[1] ?? "";
  for (const rule of ["default-src 'none'", "script-src 'self';", "frame-ancestors 'none'"]) assert.ok(policy.includes(rule), rule);
  assert.doesNotMatch(policy, /unsafe|\*/);
  const page = await read("swap/index.html", RELEASE);
  assert.doesNotMatch(page, /<script(?![^>]*src="\/swap\/)| on[a-z]+="| style="/);
  const connects = /connect-src ([^;]*)/.exec(policy)![1]!.split(" ");
  const script = await readFile(BUNDLE_PATH, "utf8");
  for (const host of connects) assert.ok(script.includes(host), host);
});

test("publishing adds the page with its security headers, and doing it twice changes nothing more", async () => {
  const folder = await mkdtemp(join(tmpdir(), "staq-site-"));
  const site = pathToFileURL(`${folder}/`);
  try {
    for (const name of ["_headers", "_redirects"]) await cp(new URL(name, SITE), new URL(name, site));
    const before = await read("_headers", site);
    await publish(site);
    const once = await read("_headers", site);
    assert.ok(once.startsWith(before.trimEnd()));
    assert.ok(once.includes(await read("_headers", RELEASE)));
    assert.ok((await read("_redirects", site)).includes("/swap  /swap/  301"));
    assert.deepEqual((await readdir(new URL("swap/", site))).sort(), ["index.html", "swap.css", "swap.js", "theme.js"]);
    await publish(site);
    assert.equal(await read("_headers", site), once);
    assert.equal(once.match(/^\/swap\/\*$/gm)?.length, 1);
  } finally {
    await rm(folder, { recursive: true });
  }
});

test("a published page is the one here, never an older copy", async () => {
  if (!existsSync(new URL("swap/", SITE))) return;
  for (const name of await readdir(new URL("swap/", RELEASE))) {
    assert.ok((await read(`swap/${name}`, SITE)) === (await read(`swap/${name}`, RELEASE)), `${name}: run publish-page again`);
  }
  assert.ok((await read("_headers", SITE)).includes(await read("_headers", RELEASE)), "the security headers are missing");
});

test("publishing changed rules replaces the old ones and leaves every other page's alone", () => {
  const rules = "/swap/*\n  Content-Security-Policy: new\n";
  const current = "# a note\n/\n  Cache-Control: a\n\n/swap/*\n  Content-Security-Policy: old\n  X-Old: 1\n\n/brand\n  Cache-Control: b\n";
  assert.equal(replaceRules(current, rules), `# a note\n/\n  Cache-Control: a\n\n/brand\n  Cache-Control: b\n\n${rules}`);
});
