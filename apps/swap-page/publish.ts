import { cp, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const SITE = new URL("../frontend/site/", import.meta.url);
export const RELEASE = new URL("./release/", import.meta.url);

const pathOf = (line: string): string | undefined => /^[^\s#]\S*/.exec(line)?.[0];

export function replaceRules(current: string, rules: string): string {
  const replaced = new Set(rules.split("\n").map(pathOf));
  let dropping = false;
  const kept = current.split("\n").filter((line) => {
    if (!/^\s+\S/.test(line)) dropping = pathOf(line) !== undefined && replaced.has(pathOf(line));
    return !dropping;
  });
  return `${kept.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n\n${rules}`;
}

export async function publish(site: URL): Promise<void> {
  await cp(new URL("swap/", RELEASE), new URL("swap/", site), { recursive: true });
  for (const name of ["_headers", "_redirects"]) {
    const [rules, current] = await Promise.all([readFile(new URL(name, RELEASE), "utf8"), readFile(new URL(name, site), "utf8")]);
    await writeFile(new URL(name, site), replaceRules(current, rules));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await publish(SITE);
