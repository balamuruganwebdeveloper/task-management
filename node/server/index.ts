import { createApp } from "./app";
import { loadConfig } from "./config";
import { createDatabase } from "./db";
import { assertDatabaseReady } from "./readiness";

async function main() {
  const config = loadConfig();
  const database = createDatabase(config);
  try {
    await assertDatabaseReady(database);
    const app = createApp({ database, config });
    const server = app.listen(config.port, config.host, () => { console.log(`Daymark Node server is listening on port ${config.port}.`); });
    let closing = false;
    const shutdown = () => {
      if (closing) return;
      closing = true;
      const timeout = setTimeout(() => { server.closeAllConnections(); }, 10000);
      timeout.unref();
      server.close(() => { clearTimeout(timeout); void database.end().then(() => process.exit(0), () => process.exit(1)); });
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
    server.on("error", () => { console.error("The Node server could not listen on its configured address."); void database.end().finally(() => { process.exitCode = 1; }); });
  } catch (error) {
    await database.end();
    throw error;
  }
}

main().catch(() => {
  console.error("Daymark could not start. Check PostgreSQL, APP_ORIGIN, SESSION_SECRET, and server configuration.");
  process.exitCode = 1;
});
