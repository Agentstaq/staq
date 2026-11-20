import { strict as assert } from "node:assert";
import { test } from "node:test";
import { commentLines, compare, inScope, withoutComments } from "./comments.ts";

test("line, block and doc comments count every line they cover", () => {
  const source = [
    "// one",
    "const a = 1; // two",
    "/**",
    " * three to five",
    " */",
    "const b = 2;",
  ].join("\n");
  assert.deepEqual(commentLines("a.ts", source), [1, 2, 3, 4, 5]);
});

test("comment markers inside strings, templates and regexes are code", () => {
  const source = [
    'const url = "https://example.com/a";',
    "const t = `a ${url} // b ${'/* c */'}`;",
    "const r = /\\/\\//;",
  ].join("\n");
  assert.deepEqual(commentLines("a.ts", source), []);
});

test("directives the tools read are not comments", () => {
  const source = ["#!/usr/bin/env node", "// @ts-expect-error: deliberate", "const a: number = '';"].join("\n");
  assert.deepEqual(commentLines("a.ts", source), []);
  assert.deepEqual(commentLines("contracts/test/A.t.sol", "// SPDX-License-Identifier: MIT\n// note"), [2]);
  assert.deepEqual(commentLines("tools/a.py", "#!/usr/bin/env python3\n# note\nx = 1  # trailing"), [2]);
});

test("each kind of file is read with its own comment syntax", () => {
  assert.deepEqual(commentLines("db/schema.sql", "-- note\nSELECT 1; -- trailing\n"), [1]);
  assert.deepEqual(commentLines(".github/workflows/ci.yml", "on:\n  # note\n  push:\n"), [2]);
  assert.deepEqual(commentLines("apps/x/Dockerfile", "# syntax=docker/dockerfile:1\n# note\nFROM node\n"), [2]);
  assert.deepEqual(commentLines("README.md", "# A heading, not a comment\n"), []);
});

test("deployed contracts, vendored code and handoff files are out of scope", () => {
  assert.equal(inScope("contracts/src/StaqHub.sol"), false);
  assert.equal(inScope("contracts/lib/forge-std/src/Test.sol"), false);
  assert.equal(inScope("apps/xbot/render.cjs"), false);
  assert.equal(inScope("contracts/test/StaqHub.t.sol"), true);
  assert.equal(inScope("packages/core/src/gate.ts"), true);
});

test("only comments may differ when a file is said to have lost only comments", () => {
  const before = "// why\nconst a = 1; // because\n\nexport { a };\n";
  assert.equal(withoutComments("a.ts", before), withoutComments("a.ts", "const a = 1;\nexport { a };\n"));
  assert.notEqual(withoutComments("a.ts", before), withoutComments("a.ts", "const a = 2;\nexport { a };\n"));
  assert.equal(withoutComments("a.sql", "-- why\nSELECT 1;\n"), withoutComments("a.sql", "SELECT 1;"));
});

test("the ratchet refuses added comment lines and asks for removed ones to be locked in", () => {
  const baseline = { "a.ts": 3, "b.ts": 2 };
  assert.deepEqual(compare(baseline, { "a.ts": 3, "b.ts": 2 }), { added: [], dropped: [] });
  assert.deepEqual(compare(baseline, { "a.ts": 4, "b.ts": 2, "c.ts": 1 }), {
    added: ["a.ts: 3 -> 4", "c.ts: 0 -> 1"],
    dropped: [],
  });
  assert.deepEqual(compare(baseline, { "a.ts": 1 }), { added: [], dropped: ["a.ts: 3 -> 1", "b.ts: 2 -> 0"] });
});
