import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export const BUNDLE_PATH = here("../frontend/site/swap/swap.js");

export async function bundle(): Promise<string> {
  const { outputFiles } = await build({
    entryPoints: [here("./src/page.ts")],
    bundle: true,
    minify: true,
    format: "iife",
    target: "es2022",
    legalComments: "none",
    write: false,
    absWorkingDir: here("."),
  });
  return outputFiles[0]!.text;
}
