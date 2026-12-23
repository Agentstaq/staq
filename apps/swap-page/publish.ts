import { cp, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const SITE = new URL("../frontend/site/", import.meta.url);
export const RELEASE = new URL("./release/", import.meta.url);

export async function publish(site: URL): Promise<void> {
  await cp(new URL("swap/", RELEASE), new URL("swap/", site), { recursive: true });
  for (const name of ["_headers", "_redirects"]) {
    const [rules, current] = await Promise.all([readFile(new URL(name, RELEASE), "utf8"), readFile(new URL(name, site), "utf8")]);
    if (!current.includes(rules)) await writeFile(new URL(name, site), `${current.trimEnd()}\n\n${rules}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await publish(SITE);
