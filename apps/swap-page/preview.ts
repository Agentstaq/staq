import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname } from "node:path";
import { RELEASE, SITE } from "./publish.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};
const port = Number(process.env.PORT ?? 3000);

const rules = await readFile(new URL("_headers", RELEASE), "utf8");
const pageHeaders = Object.fromEntries(
  [...rules.matchAll(/^ {2}([^:]+): (.*)$/gm)].map(([, name, value]) => [name!, value!])
);

createServer(async ({ url }, response) => {
  const { pathname } = new URL(url ?? "/", "http://localhost");
  const isPage = pathname.startsWith("/swap/");
  const file = pathname.endsWith("/") ? `${pathname}index.html` : pathname;
  try {
    const body = await readFile(new URL(`.${file}`, isPage ? RELEASE : SITE));
    response.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      ...(isPage ? pageHeaders : {}),
    });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
}).listen(port, "127.0.0.1", () => console.log(`Swap page: http://localhost:${port}/swap/`));
