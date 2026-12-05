import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { loadConfig, validateSchema } from "./config";
import { createDatabase } from "./db";
import type { Database } from "./types";

/** Apply pending migrations in one transaction inside the dedicated app schema. */
export async function runMigrations(database: Database, options: { schema: string; directory?: string }): Promise<string[]> {
  const schema = validateSchema(options.schema);
  const directory = options.directory || fileURLToPath(new URL("./migrations/", import.meta.url));
  const names = (await readdir(directory)).filter(name => /^\d+_[a-zA-Z0-9_-]+\.sql$/.test(name)).sort();
  if (!names.length) throw new Error("No application migrations were found.");
  const files = await Promise.all(names.map(async name => ({ name, sql: await readFile(resolve(directory, name), "utf8") })));
  const client = await database.connect();
  const applied: string[] = [];
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`daymark:migrations:${schema}`]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)");
    const { rows } = await client.query<{ version: string; checksum: string }>("SELECT version, checksum FROM schema_migrations");
    const existing = new Map(rows.map(row => [row.version, row.checksum]));
    for (const file of files) {
      const checksum = createHash("sha256").update(file.sql).digest("hex");
      if (existing.has(file.name)) {
        if (existing.get(file.name) !== checksum) throw new Error("An applied migration has changed. Add a new migration instead of modifying migration history.");
        continue;
      }
      await client.query(file.sql);
      await client.query("INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)", [file.name, checksum]);
      applied.push(file.name);
    }
    await client.query("COMMIT");
    return applied;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let database: Database | undefined;
  try {
    const config = loadConfig();
    database = createDatabase(config);
    const applied = await runMigrations(database, { schema: config.pgSchema });
    console.log(applied.length ? `Applied ${applied.length} PostgreSQL migration(s).` : "PostgreSQL migrations are up to date.");
  } catch {
    console.error("PostgreSQL migration failed. Check configuration, connectivity, permissions, and migration history.");
    process.exitCode = 1;
  } finally { await database?.end(); }
}
