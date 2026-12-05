import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/app";
import { AUTH_RATE_LIMITS } from "../server/auth";
import { loadConfig, type AppConfig } from "../server/config";
import { runMigrations } from "../server/migrate";
import type { Database } from "../server/types";
import { bulkSchema, createTaskSchema, patchTaskSchema, uuidSchema } from "../server/workspace-validation";
import type { Project, SessionResponse, Task, UserPreferences, WorkspaceResponse } from "../shared/contracts";
import type { TaskDraft } from "../../app/task-model";
import { BackupValidationError, MAX_BACKUP_BYTES, MAX_BACKUP_PROJECTS, MAX_BACKUP_TASKS, parseWorkspaceBackup, type ImportPreview, type WorkspaceBackup } from "../../app/backup-model";
import { MAX_BULK_TASKS } from "../../app/bulk-model";
import { createTestDatabase } from "./pglite-database";

type AuthenticatedSession = Extract<SessionResponse, { authenticated: true }>;
type TaskResponse = { task: Task; nextTask: Task | null };
type BulkResponse = WorkspaceResponse & { changedCount: number; affectedIds: string[]; nextTaskIds: string[] };
type ImportResponse = WorkspaceResponse & { summary: ImportPreview["summary"] };
type ApiResponse<T> = { status: number; body: T; headers: Headers; cookies: string[] };
type RequestOptions = { origin?: string | null; csrf?: string | null; headers?: Record<string, string>; rawBody?: string };

const PASSWORD = "  small steps, a strong password  ";
const STAMP = "2026-12-05T10:00:00.000Z";

/** HTTP cookie handling only: these tests never automate a browser or mock SQL. */
class ApiClient {
  readonly jar = new Map<string, string>();
  csrfToken: string | null = null;

  constructor(private readonly server: () => RunningServer) {}

  copy(): ApiClient {
    const result = new ApiClient(this.server);
    for (const [name, value] of this.jar) result.jar.set(name, value);
    result.csrfToken = this.csrfToken;
    return result;
  }

  async request<T = Record<string, unknown>>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<ApiResponse<T>> {
    const current = this.server();
    const headers = new Headers(options.headers);
    const unsafe = !["GET", "HEAD", "OPTIONS"].includes(method);
    if (unsafe) {
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
      const origin = options.origin === undefined ? current.config.origin : options.origin;
      if (origin !== null) headers.set("origin", origin);
      const csrf = options.csrf === undefined ? this.csrfToken : options.csrf;
      if (csrf) headers.set("x-csrf-token", csrf);
    }
    if (this.jar.size) headers.set("cookie", [...this.jar].map(([name, value]) => `${name}=${value}`).join("; "));
    const response = await fetch(`${current.url}${path}`, {
      method, headers, redirect: "manual", signal: AbortSignal.timeout(30_000),
      ...(unsafe ? { body: options.rawBody ?? JSON.stringify(body ?? {}) } : {}),
    });
    const cookies = response.headers.getSetCookie();
    for (const cookie of cookies) {
      const first = cookie.split(";", 1)[0];
      const split = first.indexOf("=");
      if (split < 1) continue;
      const name = first.slice(0, split);
      const value = first.slice(split + 1);
      if (!value || /(?:^|;)\s*max-age=0(?:;|$)/i.test(cookie)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    const text = await response.text();
    let data: unknown;
    try { data = text ? JSON.parse(text) : null; }
    catch { throw new Error(`${method} ${path} returned non-JSON with status ${response.status}.`); }
    if (data && typeof data === "object" && "authenticated" in data) {
      const session = data as SessionResponse;
      this.csrfToken = session.authenticated ? session.csrfToken : null;
    }
    return { status: response.status, body: data as T, headers: response.headers, cookies };
  }
}

type RunningServer = { server: Server; url: string; config: AppConfig };

async function startServer(database: Database, config: AppConfig, fixedOrigin = false): Promise<RunningServer> {
  const server = createServer(createApp({ database, config }));
  await new Promise<void>((resolveListening, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolveListening(); });
  });
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}`;
  if (!fixedOrigin) config.origin = url;
  return { server, url, config };
}

async function stopServer(server: Server) {
  await new Promise<void>((resolveClosed, reject) => {
    server.close(error => error ? reject(error) : resolveClosed());
    server.closeIdleConnections();
  });
}

async function expect<T = Record<string, unknown>>(client: ApiClient, method: string, path: string, status: number, body?: unknown, options?: RequestOptions): Promise<ApiResponse<T>> {
  const result = await client.request<T>(method, path, body, options);
  const detail = result.body && typeof result.body === "object" && "error" in result.body ? String(result.body.error) : "";
  assert.equal(result.status, status, `${method} ${path}: expected ${status}, received ${result.status}${detail ? ` (${detail})` : ""}`);
  assert.match(result.headers.get("cache-control") || "", /no-store/, `${method} ${path} must not cache private API data`);
  return result;
}

function authenticated(body: SessionResponse): AuthenticatedSession {
  assert.equal(body.authenticated, true, "Expected an authenticated public session response");
  assert(body.authenticated);
  assert.match(body.csrfToken, /^[A-Za-z0-9_-]{43}$/);
  return body;
}

function noSecrets(body: unknown) {
  const value = JSON.stringify(body);
  assert(!value.includes(PASSWORD), "A public response must never contain a password");
  assert(!/"(?:password|password_hash|token_hash|rawSessionToken|sessionSecret)"\s*:/.test(value), "A public response must not expose credential or session storage fields");
}

async function workspace(client: ApiClient): Promise<WorkspaceResponse> {
  return (await expect<WorkspaceResponse>(client, "GET", "/api/tasks", 200)).body;
}

function taskIn(data: WorkspaceResponse, id: string): Task {
  const task = [...data.tasks, ...data.trash].find(item => item.id === id);
  assert(task, `Expected task ${id} in the workspace`);
  return task;
}

async function createProject(client: ApiClient, name: string): Promise<Project> {
  return (await expect<{ project: Project }>(client, "POST", "/api/projects", 201, {
    id: randomUUID(), name, description: "A project for HTTP integration tests.", color: "green", targetDate: null,
  })).body.project;
}

async function createTask(client: ApiClient, project: Project, fields: Partial<TaskDraft> = {}): Promise<TaskResponse> {
  return (await expect<TaskResponse>(client, "POST", "/api/tasks", 201, {
    id: randomUUID(), title: "A clear next step", description: "Kept in the correct account.", status: "todo", priority: "medium",
    projectId: project.id, project: project.name, dueDate: "2026-12-09", subtasks: [], recurrence: "none", reminderAt: null, ...fields,
  })).body;
}

async function patchTask(client: ApiClient, task: Task, fields: Record<string, unknown>): Promise<TaskResponse> {
  return (await expect<TaskResponse>(client, "PATCH", `/api/tasks/${task.id}`, 200, { version: task.version, ...fields })).body;
}

function backupProject(name: string, archived = false): Project {
  return { id: randomUUID(), name, description: "Imported project details.", color: "blue", targetDate: "2027-03-31", createdAt: STAMP, updatedAt: STAMP, archivedAt: archived ? STAMP : null, version: 7 };
}

function backupTask(project: Project, title: string, fields: Partial<Task> = {}): Task {
  return { id: randomUUID(), title, description: "Backup text stays plain: <strong>not HTML</strong>.", status: "todo", priority: "high", project: project.name, projectId: project.id,
    dueDate: "2027-01-31", createdAt: STAMP, updatedAt: STAMP, completedAt: null, deletedAt: null, version: 9, isSample: false,
    subtasks: [{ id: randomUUID(), title: "Keep this checklist", done: false }], recurrence: "none", repeatAnchorDay: 31, generatedFrom: null,
    reminderAt: "2027-01-30T09:15:00.000Z", reminderDismissedAt: null, ...fields };
}

async function rejectsPg(operation: Promise<unknown>, code: string, reason: string) {
  await assert.rejects(operation, error => Boolean(error && typeof error === "object" && "code" in error && error.code === code), reason);
}

/** Standalone integration suite. All SQL runs in PGlite's PostgreSQL engine. */
export async function runIntegrationTests(): Promise<{ passed: number }> {
  const database = await createTestDatabase();
  const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: "postgres://test:test@localhost/test", PG_SSL: "disable", PG_SCHEMA: "daymark",
    APP_ORIGIN: "http://127.0.0.1:3000", SESSION_SECRET: randomBytes(48).toString("base64url") });
  let running: RunningServer | undefined;
  let passed = 0;
  async function check(name: string, operation: () => Promise<void>) {
    const started = performance.now();
    try { await operation(); }
    catch (error) { throw new Error(`FAILED: ${name}`, { cause: error }); }
    passed += 1;
    console.log(`PASS ${name} (${Math.round(performance.now() - started)} ms)`);
  }

  try {
    await check("Neon configuration chooses direct sessions and requires verified TLS", async () => {
      const base: NodeJS.ProcessEnv = { NODE_ENV: "test", DATABASE_URL: "postgres://test:test@ep-example-pooler.us-east-2.aws.neon.tech/test" };
      assert.throws(() => loadConfig(base), /direct connection/);
      const direct = loadConfig({ ...base, DATABASE_URL_UNPOOLED: "postgres://test:test@ep-example.us-east-2.aws.neon.tech/test?sslmode=require&channel_binding=require", SERVE_FRONTEND: "false" });
      assert.equal(direct.pool.host, "ep-example.us-east-2.aws.neon.tech");
      assert.deepEqual(direct.pool.ssl, { rejectUnauthorized: true });
      assert.equal(direct.pool.enableChannelBinding, true);
      assert.equal(direct.pool.max, 5);
      assert.equal(direct.serveFrontend, false);
      assert.throws(() => loadConfig({ ...base, DATABASE_URL_UNPOOLED: "postgres://test:test@ep-example.us-east-2.aws.neon.tech/test", PG_SSL: "disable" }), /verified TLS/);
      assert.throws(() => loadConfig({ NODE_ENV: "test", DATABASE_URL: "postgres://test:test@localhost/test", SERVE_FRONTEND: "yes" }), /true or false/);
    });

    await check("UUID-shaped identifiers keep legacy acceptance and normalization", async () => {
      const legacyId = "12345678-ABCD-1234-1234-1234567890AB";
      assert.equal(uuidSchema.parse(legacyId), legacyId.toLowerCase());
      assert.equal(uuidSchema.safeParse("not-a-record-identifier").success, false);
    });

    await check("constrained arrays reject oversized inputs before inspecting their elements", async () => {
      function probeEntries(length: number) {
        let reads = 0;
        // Non-enumerable fields let backup byte checks serialize without reading
        // the probe. Zod must read this schema field when it validates an element.
        const entry = Object.defineProperty({}, "id", { get: () => { reads += 1; return null; } });
        return { entries: Array.from({ length }, () => entry), reads: () => reads };
      }
      const cases = [
        { name: "task creation subtasks", maximum: 40, path: ["subtasks"],
          parse: (entries: unknown[]) => createTaskSchema.safeParse({ id: randomUUID(), title: "Bounded checklist", subtasks: entries }) },
        { name: "task update subtasks", maximum: 40, path: ["subtasks"],
          parse: (entries: unknown[]) => patchTaskSchema.safeParse({ version: 1, subtasks: entries }) },
        { name: "bulk selection", maximum: MAX_BULK_TASKS, path: ["items"],
          parse: (entries: unknown[]) => bulkSchema.safeParse({ items: entries, action: { type: "delete" } }) },
      ];
      for (const test of cases) {
        const oversized = probeEntries(test.maximum + 1);
        const result = test.parse(oversized.entries);
        assert(!result.success, `${test.name} must reject its maximum plus one`);
        assert.deepEqual(result.error.issues.map(({ code, path }) => ({ code, path })), [{ code: "too_big", path: test.path }], `${test.name} must produce only the size issue`);
        assert.equal(oversized.reads(), 0, `${test.name} must reject before walking its elements`);
        const withinBound = probeEntries(1);
        assert.equal(test.parse(withinBound.entries).success, false);
        assert(withinBound.reads() > 0, `${test.name} must validate elements when within its size bound`);
      }

      const project = backupProject("Bounded backup");
      const task = backupTask(project, "Bounded backup checklist");
      const backup: WorkspaceBackup = { app: "Daymark", schemaVersion: 2, exportedAt: STAMP, projects: [], tasks: [], trash: [] };
      const backupCases = [
        { name: "backup projects", maximum: MAX_BACKUP_PROJECTS, parse: (entries: unknown[]) => parseWorkspaceBackup({ ...backup, projects: entries }) },
        { name: "backup tasks", maximum: MAX_BACKUP_TASKS, parse: (entries: unknown[]) => parseWorkspaceBackup({ ...backup, tasks: entries }) },
        { name: "backup Trash", maximum: MAX_BACKUP_TASKS, parse: (entries: unknown[]) => parseWorkspaceBackup({ ...backup, trash: entries }) },
        { name: "backup subtasks", maximum: 40,
          parse: (entries: unknown[]) => parseWorkspaceBackup({ ...backup, projects: [project], tasks: [{ ...task, subtasks: entries }] }) },
      ];
      for (const test of backupCases) {
        const oversized = probeEntries(test.maximum + 1);
        assert.throws(() => test.parse(oversized.entries), BackupValidationError, `${test.name} must reject its maximum plus one`);
        assert.equal(oversized.reads(), 0, `${test.name} must reject before walking its elements`);
        const withinBound = probeEntries(1);
        assert.throws(() => test.parse(withinBound.entries), BackupValidationError);
        assert(withinBound.reads() > 0, `${test.name} must validate elements when within its size bound`);
      }
    });

    await check("migrations are idempotent and isolated from public tables", async () => {
      const unready = await startServer(database, config);
      try {
        const client = new ApiClient(() => unready);
        assert.equal((await expect(client, "GET", "/readyz", 503)).body.ok, false);
        await expect(client, "GET", "/api/health", 503);
      } finally { await stopServer(unready.server); }
      await database.query("CREATE TABLE public.integration_sentinel (id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
      await database.query("INSERT INTO public.integration_sentinel VALUES (1, 'keep this row')");
      const first = await runMigrations(database, { schema: "daymark" });
      assert(first.length > 0, "Fresh PostgreSQL must apply at least one migration");
      assert.deepEqual(await runMigrations(database, { schema: "daymark" }), []);
      assert.equal((await database.query<{ value: string }>("SELECT value FROM public.integration_sentinel WHERE id=1")).rows[0].value, "keep this row");
      const tables = (await database.query<{ private_users: string | null; public_users: string | null }>("SELECT to_regclass('daymark.users')::text AS private_users, to_regclass('public.users')::text AS public_users")).rows[0];
      assert(tables.private_users);
      assert.equal(tables.public_users, null);
    });

    running = await startServer(database, config);
    const currentServer = () => { assert(running); return running; };
    const anonymous = new ApiClient(currentServer);
    const alice = new ApiClient(currentServer);
    const bob = new ApiClient(currentServer);
    let aliceSession: AuthenticatedSession;
    let bobSession: AuthenticatedSession;
    let aliceProject: Project;
    let bobProject: Project;
    let aliceTask: Task;
    let bobTask: Task;
    let recurringParent: Task;
    let recurringChild: Task;
    let bulkA: Task;
    let bulkB: Task;
    let savedPreferences: UserPreferences;

    await check("anonymous API access cannot be authorized by identity headers", async () => {
      assert.deepEqual((await expect<SessionResponse>(anonymous, "GET", "/api/auth/session", 200)).body, { authenticated: false });
      const spoof = { "oai-user-id": randomUUID(), "x-oai-user-id": randomUUID(), "oai-user-email": "alice@example.test", "x-auth-request-email": "alice@example.test" };
      await expect(anonymous, "GET", "/api/tasks", 401, undefined, { headers: spoof });
      await expect(anonymous, "GET", "/api/projects", 401, undefined, { headers: spoof });
      await expect(anonymous, "GET", "/api/preferences", 401, undefined, { headers: spoof });
      await expect(anonymous, "POST", "/api/tasks", 401, { id: randomUUID(), title: "Forbidden" }, { headers: spoof });
      assert.equal((await expect(anonymous, "GET", "/api/health", 200)).body.ok, true);
    });

    await check("auth rejects missing/foreign Origin, cross-site metadata and non-JSON posts", async () => {
      const input = { name: "Alice Example", email: "alice@example.test", password: PASSWORD };
      await expect(anonymous, "POST", "/api/auth/register", 403, input, { origin: null });
      await expect(anonymous, "POST", "/api/auth/register", 403, input, { origin: "https://different.example" });
      await expect(anonymous, "POST", "/api/auth/register", 403, input, { headers: { "sec-fetch-site": "cross-site" } });
      await expect(anonymous, "POST", "/api/auth/register", 415, input, { headers: { "content-type": "text/plain" } });
      await expect(anonymous, "POST", "/api/auth/register", 400, undefined, { rawBody: "{broken" });
      await expect(anonymous, "POST", "/api/auth/register", 400, { ...input, password: "too short" });
      assert.equal((await database.query<{ count: number }>("SELECT COUNT(*)::integer AS count FROM users")).rows[0].count, 0);
    });

    await check("registration stores salted hashes and issues private revocable sessions", async () => {
      const response = await expect<SessionResponse>(alice, "POST", "/api/auth/register", 201, { name: "  Alice Example  ", email: "  ALICE@EXAMPLE.TEST  ", password: PASSWORD });
      aliceSession = authenticated(response.body);
      assert.equal(aliceSession.user.name, "Alice Example");
      assert.equal(aliceSession.user.email, "alice@example.test");
      assert.deepEqual(aliceSession.preferences, { layout: "board", sort: "newest", browserAlerts: false, notifiedKeys: [] });
      noSecrets(response.body);
      const setCookie = response.cookies.find(value => value.startsWith(`${config.cookieName}=`));
      assert(setCookie);
      assert.match(setCookie, /; HttpOnly(?:;|$)/i);
      assert.match(setCookie, /; SameSite=Lax(?:;|$)/i);
      assert.match(setCookie, /; Path=\/(?:;|$)/i);
      assert(!/; Domain=/i.test(setCookie), "Session cookies must remain host-only");
      const token = alice.jar.get(config.cookieName)!;
      assert.match(token, /^[A-Za-z0-9_-]{43}$/);
      const user = (await database.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id=$1", [aliceSession.user.id])).rows[0];
      assert.match(user.password_hash, /^scrypt\$/);
      assert(!user.password_hash.includes(PASSWORD), "Password storage must not contain the original value");
      const session = (await database.query<{ token_hash: string; expires_at: Date | string }>("SELECT token_hash, expires_at FROM sessions WHERE user_id=$1", [aliceSession.user.id])).rows[0];
      assert.equal(session.token_hash, createHash("sha256").update(token).digest("hex"));
      assert.notEqual(session.token_hash, token);
      assert(Date.parse(String(session.expires_at)) > Date.now());
      assert.equal(authenticated((await expect<SessionResponse>(alice, "GET", "/api/auth/session", 200)).body).user.id, aliceSession.user.id);
      assert.deepEqual(await workspace(alice), { projects: [], tasks: [], trash: [], canAddSamples: true });

      bobSession = authenticated((await expect<SessionResponse>(bob, "POST", "/api/auth/register", 201, { name: "Bob Example", email: "bob@example.test", password: PASSWORD })).body);
      const bobHash = (await database.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id=$1", [bobSession.user.id])).rows[0].password_hash;
      assert.notEqual(bobHash, user.password_hash, "Equal passwords need independent salts");
      const duplicate = await expect(anonymous, "POST", "/api/auth/register", 409, { name: "Someone Else", email: "alice@example.test", password: PASSWORD });
      noSecrets(duplicate.body);
      assert(!String(duplicate.body.error).includes("duplicate key"));
    });

    await check("CSRF is session-bound and GET logout cannot end a session", async () => {
      const input = { id: randomUUID(), name: "Blocked project", description: "", color: "green", targetDate: null };
      await expect(alice, "POST", "/api/projects", 403, input, { csrf: null });
      await expect(alice, "POST", "/api/projects", 403, input, { csrf: "A".repeat(43) });
      await expect(alice, "POST", "/api/projects", 403, input, { csrf: bob.csrfToken });
      await expect(alice, "POST", "/api/projects", 403, input, { origin: "https://different.example" });
      await expect(alice, "PATCH", "/api/preferences", 403, { layout: "list" }, { csrf: null });
      await expect(alice, "POST", "/api/auth/logout", 403, {}, { csrf: null });
      await expect(alice, "GET", "/api/auth/logout", 404);
      assert.equal(authenticated((await expect<SessionResponse>(alice, "GET", "/api/auth/session", 200)).body).user.id, aliceSession.user.id);
      assert.equal((await workspace(alice)).projects.length, 0);
    });

    await check("workspace CRUD is owner-isolated, validated and create-idempotent", async () => {
      aliceProject = await createProject(alice, "Launch plan");
      bobProject = await createProject(bob, "Bob's private project");
      aliceTask = (await createTask(alice, aliceProject, { title: "Alice's private task", subtasks: [{ id: randomUUID(), title: "Keep this detail", done: false }], reminderAt: "2026-12-08T10:00:00.000Z" })).task;
      bobTask = (await createTask(bob, bobProject, { title: "Bob's private task" })).task;
      const aliceData = await workspace(alice);
      const bobData = await workspace(bob);
      assert.deepEqual(aliceData.tasks.map(task => task.id), [aliceTask.id]);
      assert.deepEqual(bobData.tasks.map(task => task.id), [bobTask.id]);
      assert.equal(aliceData.canAddSamples, false);
      noSecrets(aliceData);
      // A tab still showing Bob must not receive Alice's workspace after the
      // browser's shared cookie has switched to Alice in a different tab.
      await expect(alice, "GET", "/api/tasks", 401, undefined, { headers: { "x-daymark-account": bobSession.user.id } });
      await expect(alice, "GET", "/api/preferences", 401, undefined, { headers: { "x-daymark-account": bobSession.user.id } });
      await expect(alice, "POST", "/api/projects", 401, { id: randomUUID(), name: "Stale tab" }, { headers: { "x-daymark-account": bobSession.user.id } });
      const bound = (await expect<WorkspaceResponse>(alice, "GET", "/api/tasks", 200, undefined, { headers: { "x-daymark-account": aliceSession.user.id } })).body;
      assert.deepEqual(bound, aliceData);
      await expect(bob, "PATCH", `/api/tasks/${aliceTask.id}`, 404, { version: aliceTask.version, title: "Stolen" });
      await expect(bob, "DELETE", `/api/tasks/${aliceTask.id}`, 404, { version: aliceTask.version });
      await expect(bob, "PATCH", `/api/projects/${aliceProject.id}`, 404, { version: aliceProject.version, name: "Stolen" });
      await expect(bob, "POST", "/api/tasks", 404, { id: randomUUID(), title: "Foreign project", projectId: aliceProject.id });
      await expect(alice, "POST", "/api/tasks", 400, { id: randomUUID(), title: "Bad date", projectId: aliceProject.id, dueDate: "2027-02-30" });
      await expect(alice, "POST", "/api/tasks", 400, { id: randomUUID(), title: "Unscheduled repeat", projectId: aliceProject.id, recurrence: "daily" });
      await expect(alice, "POST", "/api/tasks", 400, { id: randomUUID(), title: "Forged owner", projectId: aliceProject.id, userId: bobSession.user.id });
      await expect(alice, "POST", "/api/projects", 409, { id: randomUUID(), name: "  LAUNCH PLAN  " });
      const existing = (await expect<TaskResponse>(alice, "POST", "/api/tasks", 201, { id: aliceTask.id, title: "Do not overwrite", projectId: aliceProject.id })).body.task;
      assert.deepEqual(existing, aliceTask);
      const projectRetry = (await expect<{ project: Project }>(alice, "POST", "/api/projects", 201, { id: aliceProject.id, name: "Do not rename" })).body.project;
      assert.deepEqual(projectRetry, aliceProject);
      assert.deepEqual(await workspace(bob), bobData);
    });

    await check("project rename/archive and Trash preserve task identity and details", async () => {
      const original = aliceTask;
      aliceProject = (await expect<{ project: Project }>(alice, "PATCH", `/api/projects/${aliceProject.id}`, 200, { version: aliceProject.version, name: "Launch plan renamed", targetDate: "2027-03-31" })).body.project;
      const renamed = taskIn(await workspace(alice), aliceTask.id);
      assert.equal(renamed.project, aliceProject.name);
      assert.equal(renamed.version, original.version, "Renaming a project must not create false task version conflicts");
      assert.equal(renamed.dueDate, original.dueDate);
      await expect(alice, "PATCH", `/api/projects/${aliceProject.id}`, 409, { version: 1, description: "Stale edit" });
      aliceProject = (await expect<{ project: Project }>(alice, "PATCH", `/api/projects/${aliceProject.id}`, 200, { version: aliceProject.version, archived: true })).body.project;
      assert(aliceProject.archivedAt);
      await expect(alice, "PATCH", `/api/tasks/${aliceTask.id}`, 409, { version: original.version, priority: "high" });
      const deleted = (await expect<TaskResponse>(alice, "DELETE", `/api/tasks/${aliceTask.id}`, 200, { version: original.version })).body.task;
      assert(deleted.deletedAt);
      assert.equal((await workspace(alice)).tasks.length, 0);
      assert.equal((await workspace(alice)).trash[0].id, aliceTask.id);
      const restored = (await patchTask(alice, deleted, { restore: true })).task;
      for (const key of ["title", "description", "status", "priority", "projectId", "dueDate", "reminderAt", "recurrence"] as const) assert.equal(restored[key], original[key]);
      assert.deepEqual(restored.subtasks, original.subtasks);
      assert.equal(restored.deletedAt, null);
      await expect(alice, "PATCH", `/api/tasks/${restored.id}`, 409, { version: restored.version, title: "Still archived" });
      aliceProject = (await expect<{ project: Project }>(alice, "PATCH", `/api/projects/${aliceProject.id}`, 200, { version: aliceProject.version, archived: false })).body.project;
      aliceTask = restored;
    });

    await check("minimal project and task creation retain their field defaults", async () => {
      const projectId = randomUUID();
      const project = (await expect<{ project: Project }>(alice, "POST", "/api/projects", 201, { id: projectId, name: "Creation defaults" })).body.project;
      const { createdAt: _projectCreatedAt, updatedAt: _projectUpdatedAt, ...projectFields } = project;
      assert.deepEqual(projectFields, { id: projectId, name: "Creation defaults", description: "", color: "violet", targetDate: null, archivedAt: null, version: 1 });

      const taskId = randomUUID();
      const result = (await expect<TaskResponse>(alice, "POST", "/api/tasks", 201, { id: taskId, title: "Only required task fields" })).body;
      const { createdAt: _taskCreatedAt, updatedAt: _taskUpdatedAt, projectId: personalId, ...taskFields } = result.task;
      assert.deepEqual(taskFields, { id: taskId, title: "Only required task fields", description: "", status: "todo", priority: "medium", project: "Personal",
        dueDate: null, completedAt: null, deletedAt: null, version: 1, isSample: false, subtasks: [], recurrence: "none", repeatAnchorDay: null,
        generatedFrom: null, reminderAt: null, reminderDismissedAt: null });
      assert.equal(result.nextTask, null);
      const stored = await workspace(alice);
      assert.equal(stored.projects.find(item => item.id === personalId)?.name, "Personal");
      assert.deepEqual(taskIn(stored, taskId), result.task);
    });

    await check("partial project updates preserve omitted non-default metadata", async () => {
      const original = (await expect<{ project: Project }>(alice, "POST", "/api/projects", 201, {
        id: randomUUID(), name: "Project patch original", description: "Keep these project details.", color: "blue", targetDate: "2027-04-30",
      })).body.project;
      const renamed = (await expect<{ project: Project }>(alice, "PATCH", `/api/projects/${original.id}`, 200, {
        version: original.version, name: "Project patch renamed",
      })).body.project;
      assert.deepEqual(renamed, { ...original, name: "Project patch renamed", version: original.version + 1, updatedAt: renamed.updatedAt });
      const archived = (await expect<{ project: Project }>(alice, "PATCH", `/api/projects/${renamed.id}`, 200, {
        version: renamed.version, archived: true,
      })).body.project;
      assert(archived.archivedAt);
      assert.deepEqual(archived, { ...renamed, archivedAt: archived.archivedAt, version: renamed.version + 1, updatedAt: archived.updatedAt });
      assert.deepEqual((await workspace(alice)).projects.find(item => item.id === original.id), archived);
    });

    await check("task title and reminder-only updates preserve omitted non-default fields", async () => {
      const project = await createProject(alice, "Task patch project");
      const original = (await createTask(alice, project, { title: "Task patch original", description: "Keep this task description.", status: "in_progress", priority: "high",
        dueDate: "2027-01-10", recurrence: "weekly", reminderAt: "2027-01-09T09:00:00.000Z", subtasks: [{ id: randomUUID(), title: "Keep this subtask", done: true }] })).task;
      const renamed = await patchTask(alice, original, { title: "Task patch renamed" });
      assert.equal(renamed.nextTask, null);
      assert.deepEqual(renamed.task, { ...original, title: "Task patch renamed", version: original.version + 1, updatedAt: renamed.task.updatedAt });
      const dismissed = await patchTask(alice, renamed.task, { dismissReminder: true });
      assert(dismissed.task.reminderDismissedAt);
      assert.equal(dismissed.nextTask, null);
      assert.deepEqual(dismissed.task, { ...renamed.task, reminderDismissedAt: dismissed.task.reminderDismissedAt, version: renamed.task.version + 1, updatedAt: dismissed.task.updatedAt });
      assert.deepEqual(taskIn(await workspace(alice), original.id), dismissed.task);
    });

    await check("simultaneous optimistic updates allow one winner without lost writes", async () => {
      const version = aliceTask.version;
      const results = await Promise.all([
        alice.request<TaskResponse>("PATCH", `/api/tasks/${aliceTask.id}`, { version, title: "Concurrent choice A" }),
        alice.request<TaskResponse>("PATCH", `/api/tasks/${aliceTask.id}`, { version, title: "Concurrent choice B" }),
      ]);
      assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
      const winner = results.find(result => result.status === 200)!.body.task;
      aliceTask = taskIn(await workspace(alice), aliceTask.id);
      assert.equal(aliceTask.title, winner.title);
      assert.equal(aliceTask.version, version + 1);
    });

    await check("recurrence, checklist completion, reminders and deleted child deduplication persist", async () => {
      recurringParent = (await createTask(alice, aliceProject, { title: "Monthly planning", dueDate: "2027-01-31", recurrence: "monthly", reminderAt: "2027-01-30T09:15:00.000Z", subtasks: [{ id: randomUUID(), title: "Review the month", done: false }] })).task;
      const completed = await patchTask(alice, recurringParent, { status: "done" });
      recurringParent = completed.task;
      assert(recurringParent.completedAt);
      assert(recurringParent.subtasks.every(subtask => subtask.done));
      assert(completed.nextTask);
      recurringChild = completed.nextTask;
      assert.equal(recurringChild.generatedFrom, recurringParent.id);
      assert.equal(recurringChild.dueDate, "2027-02-28");
      assert.equal(recurringChild.repeatAnchorDay, 31);
      assert.equal(recurringChild.reminderAt, "2027-02-27T09:15:00.000Z");
      assert(recurringChild.subtasks.every(subtask => !subtask.done));
      recurringChild = (await patchTask(alice, recurringChild, { dismissReminder: true })).task;
      const dismissed = recurringChild.reminderDismissedAt;
      assert(dismissed);
      recurringChild = (await patchTask(alice, recurringChild, { reminderAt: "2027-02-27T10:15:00+01:00" })).task;
      assert.equal(recurringChild.reminderDismissedAt, dismissed, "An equivalent reminder instant must keep its dismissal");
      recurringChild = (await patchTask(alice, recurringChild, { reminderAt: "2027-02-27T11:00:00.000Z" })).task;
      assert.equal(recurringChild.reminderDismissedAt, null);
      recurringChild = (await expect<TaskResponse>(alice, "DELETE", `/api/tasks/${recurringChild.id}`, 200, { version: recurringChild.version })).body.task;
      recurringParent = (await patchTask(alice, recurringParent, { status: "todo" })).task;
      recurringParent = (await patchTask(alice, recurringParent, { status: "done" })).task;
      const all = await workspace(alice);
      const children = [...all.tasks, ...all.trash].filter(task => task.generatedFrom === recurringParent.id);
      assert.equal(children.length, 1, "Re-completion must not recreate an occurrence already in Trash");
      assert.equal(children[0].id, recurringChild.id);
      assert(children[0].deletedAt);
    });

    await check("bulk actions validate the entire selection and skip no-op version writes", async () => {
      bulkA = (await createTask(alice, aliceProject, { title: "Bulk first", priority: "low" })).task;
      bulkB = (await createTask(alice, aliceProject, { title: "Bulk second", priority: "medium" })).task;
      const before = await workspace(alice);
      await expect(alice, "POST", "/api/tasks/bulk", 409, { items: [{ id: bulkA.id, version: bulkA.version }, { id: bulkB.id, version: bulkB.version + 1 }], action: { type: "priority", priority: "high" } });
      await expect(alice, "POST", "/api/tasks/bulk", 409, { items: [{ id: bulkA.id, version: bulkA.version }, { id: bobTask.id, version: bobTask.version }], action: { type: "delete" } });
      assert.deepEqual(await workspace(alice), before);
      const noop = (await expect<BulkResponse>(alice, "POST", "/api/tasks/bulk", 200, { items: [{ id: bulkA.id, version: bulkA.version }], action: { type: "priority", priority: "low" } })).body;
      assert.equal(noop.changedCount, 0);
      assert.deepEqual(noop.affectedIds, []);
      assert.deepEqual(taskIn(noop, bulkA.id), bulkA);
      await expect(alice, "POST", "/api/tasks/bulk", 400, { items: [{ id: bulkA.id, version: bulkA.version }, { id: bulkA.id, version: bulkA.version }], action: { type: "delete" } });
      await expect(alice, "POST", "/api/tasks/bulk", 400, { items: Array.from({ length: 51 }, () => ({ id: randomUUID(), version: 1 })), action: { type: "delete" } });
      const changed = (await expect<BulkResponse>(alice, "POST", "/api/tasks/bulk", 200, { items: [bulkA, bulkB].map(({ id, version }) => ({ id, version })), action: { type: "priority", priority: "high" } })).body;
      assert.equal(changed.changedCount, 2);
      assert.deepEqual(new Set(changed.affectedIds), new Set([bulkA.id, bulkB.id]));
      bulkA = taskIn(changed, bulkA.id); bulkB = taskIn(changed, bulkB.id);
      const destination = await createProject(alice, "Bulk destination");
      const moved = (await expect<BulkResponse>(alice, "POST", "/api/tasks/bulk", 200, { items: [bulkA, bulkB].map(({ id, version }) => ({ id, version })), action: { type: "move", projectId: destination.id } })).body;
      bulkA = taskIn(moved, bulkA.id); bulkB = taskIn(moved, bulkB.id);
      assert.equal(bulkA.projectId, destination.id); assert.equal(bulkB.project, destination.name);
      const trashed = (await expect<BulkResponse>(alice, "POST", "/api/tasks/bulk", 200, { items: [bulkA, bulkB].map(({ id, version }) => ({ id, version })), action: { type: "delete" } })).body;
      const restored = (await expect<BulkResponse>(alice, "POST", "/api/tasks/bulk", 200, { items: [taskIn(trashed, bulkA.id), taskIn(trashed, bulkB.id)].map(({ id, version }) => ({ id, version })), action: { type: "restore" } })).body;
      bulkA = taskIn(restored, bulkA.id); bulkB = taskIn(restored, bulkB.id);
      assert.equal(bulkA.deletedAt, null); assert.equal(bulkB.deletedAt, null);
      assert.equal(bulkA.priority, "high"); assert.equal(bulkB.projectId, destination.id);
    });

    await check("a database failure after the first bulk write rolls back all selected tasks", async () => {
      const before = await workspace(alice);
      await database.query(`CREATE FUNCTION integration_reject_bulk() RETURNS trigger LANGUAGE plpgsql AS $test$
        BEGIN IF NEW.id = '${bulkB.id}'::uuid AND NEW.priority = 'low' THEN RAISE EXCEPTION 'forced integration failure' USING ERRCODE='23514'; END IF; RETURN NEW; END $test$;
        CREATE TRIGGER integration_bulk_failure BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION integration_reject_bulk()`);
      try {
        await expect(alice, "POST", "/api/tasks/bulk", 400, { items: [bulkA, bulkB].map(({ id, version }) => ({ id, version })), action: { type: "priority", priority: "low" } });
        assert.deepEqual(await workspace(alice), before, "Earlier writes and their version increments must roll back");
      } finally { await database.query("DROP TRIGGER integration_bulk_failure ON tasks; DROP FUNCTION integration_reject_bulk()"); }
    });

    await check("native PostgreSQL constraints reject invalid JSON, cross-owner links and deferred bad parents", async () => {
      const before = await workspace(alice);
      await rejectsPg(database.query("UPDATE tasks SET status='waiting' WHERE id=$1", [aliceTask.id]), "23514", "Status must be constrained in PostgreSQL");
      await rejectsPg(database.query("UPDATE tasks SET subtasks='{}'::jsonb WHERE id=$1", [aliceTask.id]), "23514", "Checklist storage must be a JSON array");
      await rejectsPg(database.query("UPDATE tasks SET project_id=$1 WHERE id=$2", [bobProject.id, aliceTask.id]), "23503", "Composite foreign keys must reject foreign projects");
      await rejectsPg(database.query("INSERT INTO users (id,name,email,password_hash) SELECT $1,name,email,password_hash FROM users WHERE id=$2", [randomUUID(), aliceSession.user.id]), "23505", "Email uniqueness must be a native constraint");
      const client = await database.connect();
      const deferredId = randomUUID();
      try {
        await client.query("BEGIN");
        await client.query("INSERT INTO tasks (id,user_id,title,project,project_id,created_at,updated_at,generated_from) SELECT $1,user_id,'Deferred foreign parent',project,project_id,created_at,updated_at,$2 FROM tasks WHERE id=$3", [deferredId, bobTask.id, aliceTask.id]);
        await rejectsPg(client.query("COMMIT"), "23503", "Deferred parent ownership must be checked at COMMIT");
      } finally { await client.query("ROLLBACK").catch(() => undefined); client.release(); }
      assert.equal((await database.query("SELECT id FROM tasks WHERE id=$1", [deferredId])).rows.length, 0);
      assert.deepEqual(await workspace(alice), before);
    });

    await check("backup preview/import preserves records, remaps relationships and is idempotent", async () => {
      const existing = await workspace(alice);
      const existingProject = existing.projects.find(project => project.id === aliceProject.id)!;
      const existingTask = taskIn(existing, aliceTask.id);
      const incoming = backupProject(existingProject.name);
      const archived = backupProject("Imported archive", true);
      const parent = backupTask(incoming, "Imported recurring parent", { status: "done", completedAt: STAMP, recurrence: "monthly" });
      const child = backupTask(incoming, "Imported recurring child", { dueDate: "2027-02-28", recurrence: "monthly", generatedFrom: parent.id });
      const trashTask = backupTask(incoming, "Imported Trash record", { deletedAt: STAMP, reminderDismissedAt: STAMP });
      const backup: WorkspaceBackup = { app: "Daymark", schemaVersion: 2, exportedAt: STAMP, projects: [existingProject, incoming, archived],
        tasks: [{ ...existingTask, title: "Never overwrite the existing task" }, parent, child, backupTask(archived, "Imported archived task")], trash: [trashTask] };
      let preview = (await expect<ImportPreview>(alice, "POST", "/api/workspace/import", 200, { phase: "preview", backup })).body;
      assert.deepEqual(preview.summary, { projectsToAdd: 2, projectsSkipped: 1, tasksToAdd: 3, trashToAdd: 1, tasksSkipped: 1, archivedTasksToAdd: 1 });
      assert.match(preview.token, /^[a-f0-9]{64}$/);
      assert(preview.projects.some(project => project.action === "add" && project.name.endsWith(" (imported)")));
      assert(preview.warnings.length > 0);
      assert.deepEqual(await workspace(alice), existing, "Preview must never apply the import");
      await expect(alice, "POST", "/api/workspace/import", 409, { phase: "apply", backup, previewToken: "0".repeat(64) });
      const bobBefore = await workspace(bob);
      await expect(bob, "POST", "/api/workspace/import", 409, { phase: "apply", backup, previewToken: preview.token });
      assert.deepEqual(await workspace(bob), bobBefore);
      aliceTask = (await patchTask(alice, existingTask, { description: "An edit made after preview" })).task;
      await expect(alice, "POST", "/api/workspace/import", 409, { phase: "apply", backup, previewToken: preview.token });
      preview = (await expect<ImportPreview>(alice, "POST", "/api/workspace/import", 200, { phase: "preview", backup })).body;
      const applied = (await expect<ImportResponse>(alice, "POST", "/api/workspace/import", 200, { phase: "apply", backup, previewToken: preview.token })).body;
      assert.deepEqual(applied.summary, preview.summary);
      assert.deepEqual(taskIn(applied, aliceTask.id), aliceTask, "Existing IDs keep their current details");
      const importedParent = applied.tasks.find(task => task.title === parent.title)!;
      const importedChild = applied.tasks.find(task => task.title === child.title)!;
      const importedTrash = applied.trash.find(task => task.title === trashTask.title)!;
      assert(importedParent && importedChild && importedTrash);
      assert.notEqual(importedParent.id, parent.id);
      assert.equal(importedChild.generatedFrom, importedParent.id);
      assert.equal(importedChild.projectId, importedParent.projectId);
      assert.equal(importedParent.project, `${incoming.name} (imported)`);
      assert.deepEqual(importedParent.subtasks, parent.subtasks, "Import preserves even legacy completed-task checklists");
      assert.equal(importedTrash.deletedAt, trashTask.deletedAt);
      assert.equal(importedTrash.reminderAt, trashTask.reminderAt);
      assert.equal(importedTrash.reminderDismissedAt, trashTask.reminderDismissedAt);
      assert.equal(importedParent.version, 1);
      const archivedTask = applied.tasks.find(task => task.title === "Imported archived task")!;
      assert(applied.projects.find(project => project.id === archivedTask.projectId)?.archivedAt);
      const after = await workspace(alice);
      const repeat = (await expect<ImportPreview>(alice, "POST", "/api/workspace/import", 200, { phase: "preview", backup })).body;
      assert.equal(repeat.summary.projectsToAdd + repeat.summary.tasksToAdd + repeat.summary.trashToAdd, 0);
      assert.equal(repeat.summary.tasksSkipped, backup.tasks.length + backup.trash.length);
      await expect(alice, "POST", "/api/workspace/import", 200, { phase: "apply", backup, previewToken: repeat.token });
      assert.deepEqual(await workspace(alice), after);
    });

    await check("backup validation and an insert failure leave the whole workspace unchanged", async () => {
      const before = await workspace(alice);
      const project = backupProject("Rollback import project");
      const backup: WorkspaceBackup = { app: "Daymark", schemaVersion: 2, exportedAt: STAMP, projects: [project], tasks: [backupTask(project, "Reject this imported task")], trash: [] };
      await expect(alice, "POST", "/api/workspace/import", 400, { phase: "preview", backup: { ...backup, schemaVersion: 1 } });
      await expect(alice, "POST", "/api/workspace/import", 400, { phase: "preview", backup: { ...backup, projects: [] } });
      await expect(alice, "POST", "/api/workspace/import", 400, { phase: "preview", backup: { ...backup, tasks: Array.from({ length: 500 }, () => backupTask(project, "Bounded task")), trash: [backupTask(project, "One too many", { deletedAt: STAMP })] } });
      await expect(alice, "POST", "/api/workspace/import", 413, undefined, { rawBody: `{"padding":"${"x".repeat(MAX_BACKUP_BYTES + 20_000)}"}` });
      const preview = (await expect<ImportPreview>(alice, "POST", "/api/workspace/import", 200, { phase: "preview", backup })).body;
      await database.query(`CREATE FUNCTION integration_reject_import() RETURNS trigger LANGUAGE plpgsql AS $test$
        BEGIN IF NEW.title='Reject this imported task' THEN RAISE EXCEPTION 'forced integration failure' USING ERRCODE='23514'; END IF; RETURN NEW; END $test$;
        CREATE TRIGGER integration_import_failure BEFORE INSERT ON tasks FOR EACH ROW EXECUTE FUNCTION integration_reject_import()`);
      try {
        await expect(alice, "POST", "/api/workspace/import", 400, { phase: "apply", backup, previewToken: preview.token });
        assert.deepEqual(await workspace(alice), before, "Project inserts must roll back with a later task insert failure");
      } finally { await database.query("DROP TRIGGER integration_import_failure ON tasks; DROP FUNCTION integration_reject_import()"); }
      const empty: WorkspaceBackup = { app: "Daymark", schemaVersion: 2, exportedAt: STAMP, projects: [], tasks: [], trash: [] };
      const emptyPreview = (await expect<ImportPreview>(alice, "POST", "/api/workspace/import", 200, { phase: "preview", backup: empty })).body;
      assert.equal(Object.values(emptyPreview.summary).reduce((sum, value) => sum + value, 0), 0);
      await expect(alice, "POST", "/api/workspace/import", 200, { phase: "apply", backup: empty, previewToken: emptyPreview.token });
      assert.deepEqual(await workspace(alice), before);
    });

    await check("optional sample tasks use valid IDs and clearing them preserves personal work", async () => {
      const sampler = new ApiClient(currentServer);
      await expect<SessionResponse>(sampler, "POST", "/api/auth/register", 201, { name: "Sample Explorer", email: "samples@example.test", password: PASSWORD });
      assert.equal((await workspace(sampler)).canAddSamples, true);
      const samples = (await expect<WorkspaceResponse>(sampler, "POST", "/api/tasks/sample", 201, { today: "2026-12-05" })).body;
      assert(samples.tasks.length > 0);
      assert(samples.tasks.every(task => task.isSample && /^[a-f0-9-]{36}$/.test(task.id)));
      assert.equal(samples.canAddSamples, false);
      await expect(sampler, "POST", "/api/tasks/sample", 409, { today: "2026-12-05" });
      const personal = (await createTask(sampler, samples.projects[0], { title: "Keep my own task" })).task;
      const cleared = (await expect<WorkspaceResponse & { ok: true }>(sampler, "DELETE", "/api/tasks/sample", 200)).body;
      assert.equal(cleared.ok, true);
      assert.deepEqual(cleared.tasks, [personal]);
      assert.equal(cleared.trash.length, samples.tasks.length);
      assert(cleared.trash.every(task => task.isSample && task.deletedAt));
      assert.deepEqual(cleared.projects, samples.projects);
      assert.equal(cleared.canAddSamples, false, "Samples in Trash must still prevent duplicate sample insertion");
      await expect(sampler, "POST", "/api/tasks/sample", 409, { today: "2026-12-05" });
      const before = await workspace(sampler);
      await expect(sampler, "DELETE", "/api/tasks/sample", 200);
      assert.deepEqual(await workspace(sampler), before, "Repeated clearing must not rewrite tasks already in Trash");
    });

    await check("preferences merge concurrent reminder keys and stay isolated per user", async () => {
      await expect(alice, "PATCH", "/api/preferences", 200, { layout: "list", sort: "due", browserAlerts: true, notifiedKeys: ["initial-key"] });
      const updates = await Promise.all([
        alice.request("PATCH", "/api/preferences", { notifiedKeys: ["concurrent-a"] }),
        alice.request("PATCH", "/api/preferences", { notifiedKeys: ["concurrent-b"] }),
      ]);
      assert(updates.every(result => result.status === 200));
      const merged = (await expect<{ preferences: UserPreferences }>(alice, "GET", "/api/preferences", 200)).body.preferences;
      assert.deepEqual(new Set(merged.notifiedKeys), new Set(["initial-key", "concurrent-a", "concurrent-b"]));
      assert.equal(merged.layout, "list"); assert.equal(merged.sort, "due"); assert.equal(merged.browserAlerts, true);
      await expect(alice, "PATCH", "/api/preferences", 400, { browserAlerts: "yes" });
      const keys = Array.from({ length: 500 }, (_, index) => `new-key-${index}`);
      savedPreferences = (await expect<{ preferences: UserPreferences }>(alice, "PATCH", "/api/preferences", 200, { notifiedKeys: keys })).body.preferences;
      assert.deepEqual(savedPreferences.notifiedKeys, keys);
      assert.deepEqual((await expect<{ preferences: UserPreferences }>(bob, "GET", "/api/preferences", 200)).body.preferences, { layout: "board", sort: "newest", browserAlerts: false, notifiedKeys: [] });
    });

    await check("login failures are generic, tokens rotate, and logout revokes replayed cookies", async () => {
      const existingFailure = await expect(anonymous, "POST", "/api/auth/login", 401, { email: "alice@example.test", password: "wrong password" });
      const missingFailure = await expect(anonymous, "POST", "/api/auth/login", 401, { email: "missing@example.test", password: "wrong password" });
      assert.deepEqual(existingFailure.body, missingFailure.body);
      assert.equal(existingFailure.cookies.length, 0);
      await expect(anonymous, "POST", "/api/auth/login", 401, { email: "alice@example.test", password: PASSWORD.trim() });
      const before = await workspace(alice);
      const oldSession = alice.copy();
      const oldToken = alice.jar.get(config.cookieName);
      await expect(alice, "POST", "/api/auth/login", 403, { email: "alice@example.test", password: PASSWORD }, { csrf: null });
      aliceSession = authenticated((await expect<SessionResponse>(alice, "POST", "/api/auth/login", 200, { email: "  ALICE@EXAMPLE.TEST  ", password: PASSWORD })).body);
      assert.notEqual(alice.jar.get(config.cookieName), oldToken, "Successful sign-in must rotate the browser session");
      assert.deepEqual((await expect<SessionResponse>(oldSession, "GET", "/api/auth/session", 200)).body, { authenticated: false });
      await expect(oldSession, "GET", "/api/tasks", 401);
      assert.deepEqual(aliceSession.preferences, savedPreferences);
      const loggedOutReplay = alice.copy();
      const signedOut = await expect<SessionResponse>(alice, "POST", "/api/auth/logout", 200);
      assert.deepEqual(signedOut.body, { authenticated: false });
      assert(signedOut.cookies.some(cookie => /Max-Age=0/i.test(cookie)));
      assert.equal(alice.jar.size, 0);
      await expect(alice, "GET", "/api/tasks", 401);
      await expect(loggedOutReplay, "GET", "/api/tasks", 401);
      assert.deepEqual((await expect<SessionResponse>(anonymous, "POST", "/api/auth/logout", 200)).body, { authenticated: false });
      aliceSession = authenticated((await expect<SessionResponse>(alice, "POST", "/api/auth/login", 200, { email: "alice@example.test", password: PASSWORD })).body);
      assert.deepEqual(await workspace(alice), before, "User data must survive sign-out and a fresh session");
      assert.deepEqual(aliceSession.preferences, savedPreferences);
      assert.equal(authenticated((await expect<SessionResponse>(bob, "GET", "/api/auth/session", 200)).body).user.id, bobSession.user.id);
    });

    await check("expired and tampered cookies cannot open a workspace", async () => {
      const tampered = alice.copy();
      const original = tampered.jar.get(config.cookieName)!;
      tampered.jar.set(config.cookieName, `${original.slice(0, -1)}${original.endsWith("A") ? "B" : "A"}`);
      const invalid = await expect<SessionResponse>(tampered, "GET", "/api/auth/session", 200);
      assert.deepEqual(invalid.body, { authenticated: false });
      assert(invalid.cookies.some(cookie => /Max-Age=0/i.test(cookie)));
      const hash = createHash("sha256").update(alice.jar.get(config.cookieName)!).digest("hex");
      await database.query("UPDATE sessions SET created_at=CURRENT_TIMESTAMP-INTERVAL '2 days', expires_at=CURRENT_TIMESTAMP-INTERVAL '1 day' WHERE token_hash=$1", [hash]);
      const expired = await expect<SessionResponse>(alice, "GET", "/api/auth/session", 200);
      assert.deepEqual(expired.body, { authenticated: false });
      assert(expired.cookies.some(cookie => /Max-Age=0/i.test(cookie)));
      await expect(alice, "GET", "/api/tasks", 401);
      assert.equal(authenticated((await expect<SessionResponse>(bob, "GET", "/api/auth/session", 200)).body).user.id, bobSession.user.id);
    });

    await check("auth rate limits survive an app restart and expire without leaking identities", async () => {
      const limited = new ApiClient(currentServer);
      const input = { email: "rate-limit@example.test", password: "incorrect password" };
      for (let index = 0; index < AUTH_RATE_LIMITS.login.email; index += 1) await expect(limited, "POST", "/api/auth/login", 401, input);
      const blocked = await expect(limited, "POST", "/api/auth/login", 429, input);
      assert(Number(blocked.headers.get("retry-after")) > 0);
      noSecrets(blocked.body);
      const buckets = (await database.query<{ key: string }>("SELECT key FROM auth_limits")).rows;
      assert(buckets.length > 0 && buckets.every(bucket => /^[a-f0-9]{64}$/.test(bucket.key)), "Persisted rate keys must be opaque");
      const bobBefore = await workspace(bob);
      await stopServer(running!.server);
      running = await startServer(database, config);
      await expect(limited, "POST", "/api/auth/login", 429, input);
      assert.deepEqual(await workspace(bob), bobBefore, "Sessions and workspace data must outlive an Express app instance");
      await database.query("UPDATE auth_limits SET reset_at=CURRENT_TIMESTAMP-INTERVAL '1 second'");
      await expect(limited, "POST", "/api/auth/login", 401, input);
    });

    await check("production session cookies use Secure host-only attributes", async () => {
      const productionConfig = loadConfig({ NODE_ENV: "production", DATABASE_URL: "postgres://test:test@localhost/test", PG_SSL: "disable", PG_SCHEMA: "daymark",
        APP_ORIGIN: "https://daymark.example", SESSION_SECRET: randomBytes(48).toString("base64url") });
      const production = await startServer(database, productionConfig, true);
      try {
        const client = new ApiClient(() => production);
        const response = await expect<SessionResponse>(client, "POST", "/api/auth/login", 200, { email: "bob@example.test", password: PASSWORD });
        assert(response.cookies.some(cookie => cookie.startsWith("__Host-daymark_session=") && /; Secure(?:;|$)/i.test(cookie) && /; HttpOnly(?:;|$)/i.test(cookie) && /; SameSite=Lax(?:;|$)/i.test(cookie) && /; Path=\/(?:;|$)/i.test(cookie) && !/; Domain=/i.test(cookie)));
        noSecrets(response.body);
        await expect(client, "POST", "/api/auth/logout", 200);
      } finally { await stopServer(production.server); }
    });

    console.log(`\n${passed} Node/PostgreSQL HTTP integration checks passed.`);
    return { passed };
  } finally {
    if (running?.server.listening) await stopServer(running.server);
    await database.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await runIntegrationTests(); }
  catch (error) {
    let current: unknown = error;
    while (current instanceof Error) {
      console.error(current.stack || current.message);
      current = current.cause;
    }
    process.exitCode = 1;
  }
}
