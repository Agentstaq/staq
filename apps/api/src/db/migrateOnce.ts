import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { migrate, type createDb } from "./client.ts";

type Db = ReturnType<typeof createDb>;

const TEST_MIGRATION_LOCK = 8453;

export async function migrateOnce(db: Db): Promise<void> {
  const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
  const version = createHash("sha256").update(schema).digest("hex");
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${TEST_MIGRATION_LOCK})`;
    await tx`CREATE TABLE IF NOT EXISTS test_migrations (version text PRIMARY KEY)`;
    const applied = await tx`SELECT 1 FROM test_migrations WHERE version = ${version}`;
    if (applied.length > 0) return;
    await migrate(tx as unknown as Db);
    await tx`INSERT INTO test_migrations (version) VALUES (${version})`;
  });
}
