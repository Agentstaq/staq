import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import postgres from "postgres";

/**
 * Database handle.
 *
 * Money columns are `numeric(78,0)` and come back as strings, which is
 * deliberate: letting the driver turn them into JavaScript numbers would lose
 * precision above 2^53 without any error.
 */
export type Db = ReturnType<typeof createDb>;

export function createDb(connectionString: string) {
  return postgres(connectionString, {
    max: 10,
    idle_timeout: 30,
    // Never let a connection error print the URL, which carries the password.
    onnotice: () => {},
    types: {
      bigint: postgres.BigInt,
    },
  });
}

export async function migrate(db: ReturnType<typeof createDb>): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const schema = await readFile(join(here, "schema.sql"), "utf8");
  await db.unsafe(schema);
}

/** Parse a numeric column into a bigint. Null becomes undefined, never 0n. */
export function toBigInt(value: string | null | undefined): bigint | undefined {
  if (value === null || value === undefined) return undefined;
  return BigInt(value);
}
