/**
 * Opt-in smoke test of the ACTUAL compiled server against live, direct Neon.
 * Build first, then run with the caller's Neon environment loaded:
 *   node --import tsx node/tests/neon-smoke.ts
 * A new random schema is claimed, used exclusively, and removed after the child
 * server stops. This script never uses the caller's application schema.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { loadConfig, validateSchema } from "../server/config";
import { createDatabase } from "../server/db";
import { runMigrations } from "../server/migrate";
import type { Database } from "../server/types";
import type { Project, SessionResponse, Task, UserPreferences, WorkspaceResponse } from "../shared/contracts";

type SignedIn = Extract<SessionResponse, { authenticated: true }>;
type TaskResult = { task: Task; nextTask: Task | null };
type RunningChild = { process: ChildProcess; exited: boolean; exit: Promise<void> };
const root = fileURLToPath(new URL("../../", import.meta.url));
const entry = resolve(root, "dist/server/index.mjs");
const migrations = resolve(root, "dist/server/migrations");
const generatedSchema = `daymark_verify_${randomBytes(12).toString("hex")}`;
const password = `  ${randomBytes(24).toString("base64url")}  `;
const sessionSecret = randomBytes(48).toString("base64url");
const lifecycle = new AbortController();

class SmokeFailure extends Error {}
function safeErrorCodes(error: unknown): string {
  if (!error || typeof error !== "object") return "unknown";
  const value = error as { code?: unknown; errors?: unknown[] };
  const candidates = [value.code, ...(Array.isArray(value.errors) ? value.errors.map(item => item && typeof item === "object" ? (item as { code?: unknown }).code : undefined) : [])];
  const codes = [...new Set(candidates.filter((code): code is string => typeof code === "string" && /^[A-Z0-9_]{2,64}$/.test(code)))];
  return codes.length ? codes.join(", ") : "unknown";
}
function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new SmokeFailure(message);
}
function checkNotInterrupted() {
  if (lifecycle.signal.aborted) throw new SmokeFailure("Verification was interrupted or exceeded its time limit.");
}
function noSecrets(value: unknown, rawCookie: string | null) {
  const serialized = JSON.stringify(value);
  ensure(!serialized.includes(password), "An API response exposed a test password.");
  if (rawCookie) ensure(!serialized.includes(rawCookie), "An API response exposed a raw session token.");
  ensure(!/"(?:password|password_hash|passwordHash|token_hash|tokenHash|rawSessionToken|sessionSecret)"\s*:/.test(serialized), "An API response exposed a private credential field.");
}

class Client {
  cookie: string | null = null;
  csrf: string | null = null;
  constructor(readonly origin: string, readonly cookieName: string) {}

  async request<T>(method: string, path: string, status: number, body?: unknown): Promise<T> {
    checkNotInterrupted();
    const mutation = !["GET", "HEAD", "OPTIONS"].includes(method);
    const headers = new Headers();
    if (this.cookie) headers.set("cookie", `${this.cookieName}=${this.cookie}`);
    if (mutation) {
      headers.set("content-type", "application/json");
      headers.set("origin", this.origin);
      if (this.csrf) headers.set("x-csrf-token", this.csrf);
    }
    const response = await fetch(`${this.origin}${path}`, {
      method, headers, redirect: "manual", signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(30_000)]),
      ...(mutation ? { body: JSON.stringify(body ?? {}) } : {}),
    });
    ensure(response.status === status, "An HTTP status did not match the expected service behavior.");
    ensure(/no-store/.test(response.headers.get("cache-control") || ""), "A private API response was cacheable.");
    for (const header of response.headers.getSetCookie()) {
      const first = header.split(";", 1)[0];
      if (!first.startsWith(`${this.cookieName}=`)) continue;
      const value = first.slice(this.cookieName.length + 1);
      this.cookie = !value || /(?:^|;)\s*max-age=0(?:;|$)/i.test(header) ? null : value;
    }
    let result: unknown;
    try { result = await response.json(); } catch { throw new SmokeFailure("A service returned a non-JSON API response."); }
    noSecrets(result, this.cookie);
    if (result && typeof result === "object" && "authenticated" in result) {
      const session = result as SessionResponse;
      this.csrf = session.authenticated ? session.csrfToken : null;
    }
    return result as T;
  }
}

async function availablePort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolveListening, reject) => {
    reservation.once("error", () => reject(new SmokeFailure("A local verification port could not be reserved.")));
    reservation.listen(0, "127.0.0.1", resolveListening);
  });
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolveClosed, reject) => reservation.close(error => error ? reject(new SmokeFailure("The local verification port could not be released.")) : resolveClosed()));
  return port;
}

function startChild(env: NodeJS.ProcessEnv): RunningChild {
  checkNotInterrupted();
  const child = spawn(process.execPath, [entry], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  const state: RunningChild = { process: child, exited: false, exit: Promise.resolve() };
  state.exit = new Promise<void>(resolveExit => {
    const finished = () => { state.exited = true; resolveExit(); };
    child.once("exit", finished);
    child.once("error", finished);
  });
  // Drain but never forward child output: future server errors must not expose
  // connection strings, credentials, cookies, or raw request data in this test.
  child.stdout?.on("data", () => {});
  child.stderr?.on("data", () => {});
  child.stdout?.on("error", () => {});
  child.stderr?.on("error", () => {});
  return state;
}

async function waitReady(child: RunningChild, origin: string): Promise<void> {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    checkNotInterrupted();
    ensure(!child.exited, "The compiled Node server exited before becoming ready.");
    try {
      const response = await fetch(`${origin}/readyz`, { signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(2_000)]) });
      if (response.status === 200 && (await response.json() as { ok?: boolean }).ok === true) {
        ensure(!child.exited, "The compiled Node server exited during readiness verification.");
        return;
      }
      await response.body?.cancel();
    } catch { checkNotInterrupted(); }
    await delay(200, undefined, { signal: lifecycle.signal });
  }
  throw new SmokeFailure("The compiled Node server did not become ready within the time limit.");
}

async function stopChild(child: RunningChild | undefined): Promise<boolean> {
  if (!child || child.exited) return true;
  child.process.kill("SIGTERM");
  await Promise.race([child.exit, delay(5_000, undefined, { ref: false })]);
  if (!child.exited) {
    child.process.kill("SIGKILL");
    await Promise.race([child.exit, delay(5_000, undefined, { ref: false })]);
  }
  return child.exited;
}

function signedIn(session: SessionResponse): SignedIn {
  ensure(session.authenticated, "The account service did not establish a session.");
  ensure(/^[A-Za-z0-9_-]{43}$/.test(session.csrfToken), "The authenticated session did not include a valid CSRF token.");
  return session;
}

async function main() {
  let database: Database | undefined;
  let child: RunningChild | undefined;
  let claimedSchema = false;
  let removedSchema = false;
  let stage = "configuration";
  let failure: string | undefined;
  let cleanupFailure = false;
  let passed = 0;
  const pass = (label: string) => { passed += 1; console.log(`PASS ${label}`); };
  const interrupt = () => { lifecycle.abort(); child?.process.kill("SIGTERM"); };
  const timeout = setTimeout(interrupt, 180_000);
  timeout.unref();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);

  try {
    await access(entry);
    await access(resolve(migrations, "001_initial.sql"));
    const port = await availablePort();
    const origin = `http://127.0.0.1:${port}`;
    const env: NodeJS.ProcessEnv = { ...process.env,
      ...(process.env.DATABASE_URL_UNPOOLED ? { DATABASE_URL: process.env.DATABASE_URL_UNPOOLED } : {}),
      NODE_ENV: "development", APP_ORIGIN: origin, HOST: "127.0.0.1", PORT: String(port),
      SESSION_SECRET: sessionSecret, PG_SCHEMA: generatedSchema, PG_SSL: "verify-full", PG_POOL_MAX: "2", TRUST_PROXY: "0", SERVE_FRONTEND: "false",
    };
    const config = loadConfig(env);
    const host = String(config.pool.host || "").toLowerCase();
    ensure(host.endsWith(".neon.tech"), "This opt-in test requires a live Neon PostgreSQL endpoint.");
    ensure(!/(?:^|[.-])pooler(?:[.-]|$)/.test(host), "This test requires a direct Neon endpoint; configure DATABASE_URL_UNPOOLED.");
    ensure(config.pool.ssl && typeof config.pool.ssl === "object" && config.pool.ssl.rejectUnauthorized === true, "Verified PostgreSQL TLS is required.");
    ensure(config.pgSchema === generatedSchema && /^daymark_verify_[0-9a-f]{24}$/.test(generatedSchema), "The generated verification schema was not isolated.");
    validateSchema(generatedSchema);
    database = createDatabase(config);

    stage = "live Neon connection and verified TLS";
    const tlsClient = await database.connect();
    try {
      // Inspect the client-facing TLS socket, because Neon terminates TLS at its
      // proxy and pg_stat_ssl describes the separate proxy-to-Postgres hop.
      const socket = (tlsClient as typeof tlsClient & { connection?: { stream?: { encrypted?: unknown; authorized?: unknown } } }).connection?.stream;
      ensure(socket?.encrypted === true && socket.authorized === true, "The real pg client did not establish an authorized TLS socket.");
      await tlsClient.query("SELECT 1");
    } finally { tlsClient.release(); }
    stage = "isolated schema creation and migration";
    const before = await database.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [generatedSchema]);
    ensure(before.rows.length === 0, "The generated schema already exists; refusing to use or remove it.");
    checkNotInterrupted();
    // Claim the exact fresh namespace before runMigrations' IF NOT EXISTS. A
    // concurrent collision fails here and never grants this process cleanup rights.
    await database.query(`CREATE SCHEMA "${generatedSchema}"`);
    claimedSchema = true;
    checkNotInterrupted();
    await runMigrations(database, { schema: generatedSchema, directory: migrations });
    const schema = await database.query<{ name: string }>("SELECT current_schema() AS name");
    ensure(schema.rows[0]?.name === generatedSchema, "The database connection is not using the verification schema.");
    pass("live Neon direct connection uses verified TLS and a fresh isolated schema");

    stage = "compiled API server startup";
    child = startChild(env);
    await waitReady(child, origin);
    const client = new Client(origin, config.cookieName);
    const health = await client.request<{ ok: boolean }>("GET", "/api/health", 200);
    ensure(health.ok, "The real database readiness check failed.");
    const page = await fetch(`${origin}/login`, { signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(15_000)]) });
    ensure(page.status === 404, "The backend-only release unexpectedly serves frontend pages.");
    await page.body?.cancel();
    pass("actual compiled Node API process serves database readiness without frontend assets");

    stage = "account registration and stored credentials";
    const anonymous = await client.request<SessionResponse>("GET", "/api/auth/session", 200);
    ensure(!anonymous.authenticated, "A fresh client unexpectedly had a session.");
    const email = `neon-smoke-${randomBytes(10).toString("hex")}@example.test`;
    const session = signedIn(await client.request<SessionResponse>("POST", "/api/auth/register", 201, { name: "Neon verification", email, password }));
    ensure(client.cookie && /^[A-Za-z0-9_-]{43}$/.test(client.cookie), "Registration did not set an opaque session cookie.");
    const initialCookie = client.cookie;
    const initialHash = createHash("sha256").update(initialCookie).digest("hex");
    const storedUser = await database.query<{ id: string; password_hash: string }>("SELECT id, password_hash FROM users WHERE id = $1", [session.user.id]);
    ensure(storedUser.rows.length === 1 && /^scrypt\$131072\$8\$1\$/.test(storedUser.rows[0].password_hash), "PostgreSQL did not store the expected password hash.");
    ensure(!storedUser.rows[0].password_hash.includes(password), "PostgreSQL stored a plaintext test password.");
    const storedSession = await database.query<{ token_hash: string }>("SELECT token_hash FROM sessions WHERE user_id = $1", [session.user.id]);
    ensure(storedSession.rows.some(row => row.token_hash === initialHash), "The session was not persisted as a token hash in PostgreSQL.");
    ensure(storedSession.rows.every(row => row.token_hash !== initialCookie), "PostgreSQL stored a raw session token.");
    pass("registration persists a salted password hash and a hash-only session in Neon");

    stage = "project and task create/update/list persistence";
    const project = (await client.request<{ project: Project }>("POST", "/api/projects", 201, {
      id: randomUUID(), name: "Neon smoke project", description: "Isolated live database verification.", color: "blue", targetDate: null,
    })).project;
    const created = (await client.request<TaskResult>("POST", "/api/tasks", 201, {
      id: randomUUID(), title: "Verify the real Node and PostgreSQL path", description: "Created through the compiled server.",
      status: "todo", priority: "medium", projectId: project.id, project: project.name, dueDate: "2027-01-15",
      subtasks: [{ id: randomUUID(), title: "Check persistence", done: false }], recurrence: "none", reminderAt: null,
    })).task;
    const updated = (await client.request<TaskResult>("PATCH", `/api/tasks/${created.id}`, 200, {
      version: created.version, status: "in_progress", priority: "high", description: "Updated through the compiled server and kept in PostgreSQL.",
    })).task;
    ensure(updated.version === created.version + 1 && updated.status === "in_progress", "The task update did not use its persisted version.");
    const listed = await client.request<WorkspaceResponse>("GET", "/api/tasks", 200);
    ensure(listed.tasks.some(task => task.id === updated.id && task.description === updated.description), "The task was missing from a fresh API read.");
    const storedTask = await database.query<{ user_id: string; project_id: string; status: string; description: string; version: number }>(
      "SELECT user_id, project_id, status, description, version FROM tasks WHERE id = $1", [updated.id],
    );
    ensure(storedTask.rows.length === 1 && storedTask.rows[0].user_id === session.user.id && storedTask.rows[0].project_id === project.id
      && storedTask.rows[0].description === updated.description && storedTask.rows[0].status === "in_progress" && storedTask.rows[0].version === updated.version,
    "The SQL row did not match the account-scoped task returned by the API.");
    pass("project and task create/update/list requests persist the expected owner-scoped SQL records");

    stage = "preferences persistence";
    const desiredPreferences: UserPreferences = { layout: "list", sort: "priority", browserAlerts: true, notifiedKeys: [`neon-smoke-${randomUUID()}`] };
    const preferences = (await client.request<{ preferences: UserPreferences }>("PATCH", "/api/preferences", 200, desiredPreferences)).preferences;
    ensure(JSON.stringify(preferences) === JSON.stringify(desiredPreferences), "The preference update did not match the requested values.");
    const storedPreferences = await database.query<{ layout: string; sort: string; browser_alerts: boolean; notified_keys: string[] }>(
      "SELECT layout, sort, browser_alerts, notified_keys FROM user_preferences WHERE user_id = $1", [session.user.id],
    );
    ensure(storedPreferences.rows[0]?.layout === "list" && storedPreferences.rows[0].sort === "priority" && storedPreferences.rows[0].browser_alerts === true
      && storedPreferences.rows[0].notified_keys.includes(desiredPreferences.notifiedKeys[0]), "Preferences were not saved to PostgreSQL.");
    pass("layout, sort, browser-alert preference, and notification history persist in Neon");

    stage = "compiled process restart persistence";
    ensure(await stopChild(child), "The first compiled server process could not be stopped.");
    child = undefined;
    child = startChild(env);
    await waitReady(child, origin);
    const reloadedSession = signedIn(await client.request<SessionResponse>("GET", "/api/auth/session", 200));
    ensure(reloadedSession.user.id === session.user.id && JSON.stringify(reloadedSession.preferences) === JSON.stringify(desiredPreferences), "The session or preferences did not survive a server restart.");
    const reloadedWorkspace = await client.request<WorkspaceResponse>("GET", "/api/tasks", 200);
    ensure(reloadedWorkspace.tasks.some(task => task.id === updated.id && task.version === updated.version), "Task data did not survive a server restart.");
    pass("session, tasks, and preferences survive an actual compiled-server process restart");

    stage = "logout revocation and repeat login";
    const loggedOut = await client.request<SessionResponse>("POST", "/api/auth/logout", 200, {});
    ensure(!loggedOut.authenticated && client.cookie === null, "Logout did not clear the browser session.");
    const revoked = await database.query("SELECT 1 FROM sessions WHERE token_hash = $1", [initialHash]);
    ensure(revoked.rows.length === 0, "Logout did not revoke the stored session.");
    const replay = new Client(origin, config.cookieName);
    replay.cookie = initialCookie;
    await replay.request("GET", "/api/tasks", 401);
    ensure(!(await replay.request<SessionResponse>("GET", "/api/auth/session", 200)).authenticated, "A revoked session cookie still authenticated.");
    const loggedIn = signedIn(await client.request<SessionResponse>("POST", "/api/auth/login", 200, { email, password }));
    ensure(loggedIn.user.id === session.user.id && client.cookie && client.cookie !== initialCookie, "Login did not establish a fresh session for the persisted account.");
    const afterLogin = await client.request<WorkspaceResponse>("GET", "/api/tasks", 200);
    ensure(afterLogin.tasks.some(task => task.id === updated.id && task.description === updated.description), "Saved tasks disappeared after logout and login.");
    ensure(JSON.stringify(loggedIn.preferences) === JSON.stringify(desiredPreferences), "Saved preferences disappeared after logout and login.");
    pass("logout revokes replayed cookies and a fresh login restores persisted account data");
  } catch (error) {
    failure = error instanceof SmokeFailure ? `${stage}: ${error.message}` : `${stage} failed (error code: ${safeErrorCodes(error)}); connection details and sensitive output are withheld.`;
  } finally {
    clearTimeout(timeout);
    const stopped = await stopChild(child).catch(() => false);
    if (!stopped) cleanupFailure = true;
    if (database && claimedSchema && stopped) {
      try {
        // Cleanup authorization comes only from this process's successful CREATE
        // of this exact generated name, never from PG_SCHEMA or caller input.
        ensure(/^daymark_verify_[0-9a-f]{24}$/.test(generatedSchema), "The cleanup schema guard failed.");
        validateSchema(generatedSchema);
        await database.query(`DROP SCHEMA "${generatedSchema}" CASCADE`);
        const remaining = await database.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [generatedSchema]);
        ensure(remaining.rows.length === 0, "The isolated verification schema remains after cleanup.");
        removedSchema = true;
        pass("child process stopped and only its newly claimed verification schema was removed");
      } catch { cleanupFailure = true; }
    }
    await database?.end().catch(() => { cleanupFailure = true; });
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
  if (failure || cleanupFailure) {
    console.error(`FAIL ${failure || "Verification cleanup did not finish safely."}`);
    if (claimedSchema && !removedSchema) console.error(`Isolated cleanup target retained: ${generatedSchema}`);
    process.exitCode = 1;
  } else console.log(`PASS live Neon smoke test completed (${passed} checks).`);
}

main().catch(() => {
  console.error("FAIL Neon verification could not finish safely; sensitive error details are withheld.");
  process.exitCode = 1;
});
