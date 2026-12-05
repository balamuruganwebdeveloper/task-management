import { Pool } from "pg";
import type { AppConfig } from "./config";
import type { Database } from "./types";

/** Real PostgreSQL in production; tests inject a Database into createApp instead. */
export function createDatabase(config: Pick<AppConfig, "pool">): Database {
  const pool = new Pool(config.pool);
  pool.on("error", () => { console.error("An idle PostgreSQL connection failed."); });
  return pool;
}
