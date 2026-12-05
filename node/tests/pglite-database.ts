import { PGlite } from "@electric-sql/pglite";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Database, DatabaseClient, DatabaseResult, QueryResultRow } from "../server/types";

/** Isolated PostgreSQL engine for tests/explicit QA only. Production always uses pg. */
export async function createTestDatabase(options: { directory?: string; schema?: string } = {}): Promise<Database> {
  if (options.directory) await mkdir(dirname(options.directory), { recursive: true });
  const engine = new PGlite(options.directory);
  await engine.waitReady;
  const schema = options.schema || "daymark";
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error("Invalid test schema.");
  await engine.exec(`SET search_path TO "${schema}", pg_catalog`);
  let queue: Promise<void> = Promise.resolve();
  let closed = false;
  async function acquire() {
    let unlock!: () => void;
    const previous = queue;
    queue = new Promise<void>(resolve => { unlock = resolve; });
    await previous;
    if (closed) { unlock(); throw new Error("Test database is closed."); }
    return unlock;
  }
  async function query<T extends QueryResultRow = QueryResultRow>(sql: string, values?: unknown[]): Promise<DatabaseResult<T>> {
    if (values?.length) {
      const result = await engine.query<T>(sql, values);
      return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
    }
    const results = await engine.exec(sql);
    const result = results.at(-1);
    return { rows: (result?.rows ?? []) as T[], rowCount: result?.affectedRows ?? result?.rows.length ?? 0 };
  }
  return {
    async query<T extends QueryResultRow = QueryResultRow>(sql: string, values?: unknown[]) {
      const release = await acquire();
      try { return await query<T>(sql, values); } finally { release(); }
    },
    async connect(): Promise<DatabaseClient> {
      const unlock = await acquire();
      let released = false;
      return { query: <T extends QueryResultRow = QueryResultRow>(sql: string, values?: unknown[]) => {
        if (released) return Promise.reject(new Error("Test client has been released."));
        return query<T>(sql, values);
      }, release() { if (!released) { released = true; unlock(); } } };
    },
    async end() { const unlock = await acquire(); try { closed = true; await engine.close(); } finally { unlock(); } },
  };
}
