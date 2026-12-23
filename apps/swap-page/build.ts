import { writeFile } from "node:fs/promises";
import { BUNDLE_PATH, bundle } from "./bundle.ts";

await writeFile(BUNDLE_PATH, await bundle());
