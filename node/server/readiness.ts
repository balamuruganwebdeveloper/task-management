import type { Database } from "./types";

/** A connected but unmigrated database is not a ready Daymark workspace. */
export async function assertDatabaseReady(database: Database): Promise<void> {
  const { rows } = await database.query<{ version: string }>("SELECT version FROM schema_migrations WHERE version = $1", ["001_initial.sql"]);
  if (rows.length !== 1) throw new Error("Apply Daymark's PostgreSQL migrations before starting the server.");
  // LIMIT 0 verifies required relations, columns and read access without
  // scanning or returning account data.
  await database.query(`SELECT u.id, s.id, p.id, t.id, pref.user_id, limits.key
    FROM users u, sessions s, projects p, tasks t, user_preferences pref, auth_limits limits LIMIT 0`);
}
