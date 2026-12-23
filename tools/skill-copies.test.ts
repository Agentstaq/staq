import { strict as assert } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { inflateRawSync } from "node:zlib";

const ROOT = join(import.meta.dirname, "..");
const SITE = join(ROOT, "apps/frontend/site");
const AGENTS = join(SITE, "agents");
const NOT_BUNDLED = ["index.html", "onchain-agent.zip"];

const text = (bytes: Buffer): string => bytes.toString("latin1").replaceAll("\r\n", "\n");
const read = (path: string): string => text(readFileSync(path));

function filesIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1).replaceAll("\\", "/"))
    .sort();
}

function unzip(path: string): Map<string, string> {
  const zip = readFileSync(path);
  const end = zip.lastIndexOf(Buffer.from("PK\x05\x06"));
  const files = new Map<string, string>();
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const [size, nameLength, extraLength, commentLength, header] = [
      zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32), zip.readUInt32LE(at + 42),
    ];
    const start = header + 30 + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28);
    const body = zip.subarray(start, start + size);
    files.set(zip.toString("utf8", at + 46, at + 46 + nameLength), text(zip.readUInt16LE(at + 10) === 0 ? body : inflateRawSync(body)));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

const skill = ["SKILL.md", ...filesIn(join(ROOT, "skill/staq/references")).map((name) => `references/${name}`)];

for (const copy of [join(SITE, "skill"), join(AGENTS, "skills/staq")]) {
  test(`${copy.slice(ROOT.length + 1)} holds the current skill`, () => {
    assert.deepEqual(filesIn(join(copy, "references")).map((name) => `references/${name}`), skill.slice(1));
    for (const name of skill) assert.ok(read(join(copy, name)) === read(join(ROOT, "skill/staq", name)), `${name} is out of date`);
  });
}

test("the agents download and agents.md match the page's files (run python3 tools/bundle_agents.py)", () => {
  const bundle = unzip(join(AGENTS, "onchain-agent.zip"));
  const expected = filesIn(AGENTS).filter((name) => !NOT_BUNDLED.includes(name));
  assert.deepEqual([...bundle.keys()].sort(), expected.map((name) => `onchain-agent/${name}`).sort());
  for (const name of expected) assert.ok(bundle.get(`onchain-agent/${name}`) === read(join(AGENTS, name)), `${name} is out of date`);
  assert.ok(read(join(SITE, "agents.md")) === read(join(AGENTS, "SKILL.md")), "agents.md is out of date");
});
