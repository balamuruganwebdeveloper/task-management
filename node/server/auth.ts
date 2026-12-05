import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { parse as parseCookie, serialize as serializeCookie } from "cookie";
import { Router, json, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { defaultPreferences, type PublicUser, type SessionResponse, type UserPreferences } from "../shared/contracts";
import type { AppConfig } from "./config";
import { HttpError, type AuthContext, type Database, type DatabaseClient, type DatabaseQuery } from "./types";

const SCRYPT = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } as const;
const KEY_BYTES = 64;
const DUMMY_SALT = Buffer.from("4966f2f9550bbfef98c8f8c051b48397", "hex");
const DUMMY_KEY = Buffer.alloc(KEY_BYTES);
const unsafe = (request: Request) => !["GET", "HEAD", "OPTIONS"].includes(request.method);
const canonicalEmail = z.string().trim().max(254).email("Enter a valid email address.").transform(value => value.toLowerCase());
const registration = z.object({ name: z.string().trim().min(1, "Enter your name.").max(80), email: canonicalEmail,
  password: z.string().min(12, "Use a password with at least 12 characters.").max(128, "Keep the password to 128 characters or fewer.") }).strict();
const loginInput = z.object({ email: canonicalEmail, password: z.string().min(1).max(128) }).strict();
const preferencesPatch = z.object({ layout: z.enum(["board", "list", "calendar"]).optional(), sort: z.enum(["newest", "due", "priority"]).optional(),
  browserAlerts: z.boolean().optional(), notifiedKeys: z.array(z.string().min(1).max(256)).max(500).optional() }).strict();

export const AUTH_RATE_LIMITS = {
  login: { seconds: 15 * 60, email: 10, ip: 60 },
  register: { seconds: 60 * 60, email: 5, ip: 20 },
} as const;

// Bound memory consumed by scrypt across concurrent auth requests. Password work
// remains asynchronous; queued requests also remain subject to PostgreSQL limits.
let passwordWorkers = 0;
const passwordQueue: (() => void)[] = [];
async function passwordKey(password: string, salt: Buffer): Promise<Buffer> {
  if (passwordWorkers >= 2) {
    if (passwordQueue.length >= 16) throw new HttpError(503, "Sign-in is busy. Please try again shortly.");
    await new Promise<void>(resolve => { passwordQueue.push(resolve); });
  } else passwordWorkers += 1;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, KEY_BYTES, SCRYPT, (error, key) => error ? reject(error) : resolve(key));
    });
  } finally {
    const next = passwordQueue.shift();
    if (next) next(); else passwordWorkers -= 1;
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await passwordKey(password, salt);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(password: string, encoded?: string): Promise<boolean> {
  const parts = encoded?.split("$") || [];
  const valid = parts.length === 6 && parts[0] === "scrypt" && parts[1] === String(SCRYPT.N) && parts[2] === String(SCRYPT.r) && parts[3] === String(SCRYPT.p)
    && /^[A-Za-z0-9_-]{22}$/.test(parts[4]) && /^[A-Za-z0-9_-]{86}$/.test(parts[5]);
  const salt = valid ? Buffer.from(parts[4], "base64url") : DUMMY_SALT;
  const expected = valid ? Buffer.from(parts[5], "base64url") : DUMMY_KEY;
  const actual = await passwordKey(password, salt);
  return timingSafeEqual(actual, expected) && valid;
}

function tokenHash(token: string): string { return createHash("sha256").update(token).digest("hex"); }
function csrfToken(token: string, config: AppConfig): string { return createHmac("sha256", config.sessionSecret).update(`daymark-csrf-v1:${token}`).digest("base64url"); }
function suppliedSession(request: Request, config: AppConfig): string | null {
  const token = parseCookie(request.headers.cookie || "")[config.cookieName];
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}
function writeCookie(response: Response, rawToken: string, config: AppConfig): void {
  response.append("Set-Cookie", serializeCookie(config.cookieName, rawToken, {
    path: "/", httpOnly: true, secure: config.production, sameSite: "lax", maxAge: config.sessionTtlSeconds,
  }));
}
function clearCookie(response: Response, config: AppConfig): void {
  response.append("Set-Cookie", serializeCookie(config.cookieName, "", {
    path: "/", httpOnly: true, secure: config.production, sameSite: "lax", maxAge: 0, expires: new Date(0),
  }));
}

type PreferencesRow = { layout: UserPreferences["layout"]; sort: UserPreferences["sort"]; browser_alerts: boolean; notified_keys: string[] };
async function readPreferences(database: DatabaseQuery, userId: string): Promise<UserPreferences> {
  const { rows } = await database.query<PreferencesRow>("SELECT layout, sort, browser_alerts, notified_keys FROM user_preferences WHERE user_id = $1", [userId]);
  const row = rows[0];
  return row ? { layout: row.layout, sort: row.sort, browserAlerts: row.browser_alerts, notifiedKeys: row.notified_keys } : defaultPreferences();
}
async function sessionResponse(database: DatabaseQuery, context: AuthContext): Promise<SessionResponse> {
  return { authenticated: true, user: context.user, csrfToken: context.csrfToken, preferences: await readPreferences(database, context.user.id) };
}

async function inTransaction<T>(database: Database, operation: (client: DatabaseClient) => Promise<T>): Promise<T> {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
}

async function newSession(client: DatabaseClient, user: PublicUser, oldToken: string | null, config: AppConfig): Promise<AuthContext> {
  if (oldToken) await client.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash(oldToken)]);
  await client.query("DELETE FROM sessions WHERE user_id = $1 AND expires_at <= CURRENT_TIMESTAMP", [user.id]);
  const rawSessionToken = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const hash = tokenHash(rawSessionToken);
  const { rows } = await client.query<{ expires_at: Date | string }>(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, CURRENT_TIMESTAMP + ($4::double precision * INTERVAL '1 second')) RETURNING expires_at",
    [id, user.id, hash, config.sessionTtlSeconds],
  );
  return { user, session: { id, tokenHash: hash, expiresAt: new Date(rows[0].expires_at).toISOString() }, rawSessionToken, csrfToken: csrfToken(rawSessionToken, config) };
}

async function enforceRateLimit(database: Database, request: Request, response: Response, email: string, kind: keyof typeof AUTH_RATE_LIMITS, config: AppConfig): Promise<void> {
  const limits = AUTH_RATE_LIMITS[kind];
  const ip = request.ip || request.socket.remoteAddress || "unknown";
  const results = await Promise.all((["email", "ip"] as const).map(async scope => {
    const identity = scope === "email" ? email : ip;
    const key = createHmac("sha256", config.sessionSecret).update(`daymark-auth-limit-v1:${kind}:${scope}:${identity}`).digest("hex");
    const { rows } = await database.query<{ attempts: number; retry_after: string | number }>(
      `INSERT INTO auth_limits (key, attempts, reset_at) VALUES ($1, 1, CURRENT_TIMESTAMP + ($2::double precision * INTERVAL '1 second'))
       ON CONFLICT (key) DO UPDATE SET
         attempts = CASE WHEN auth_limits.reset_at <= CURRENT_TIMESTAMP THEN 1 ELSE auth_limits.attempts + 1 END,
         reset_at = CASE WHEN auth_limits.reset_at <= CURRENT_TIMESTAMP THEN EXCLUDED.reset_at ELSE auth_limits.reset_at END
       RETURNING attempts, EXTRACT(EPOCH FROM (reset_at - CURRENT_TIMESTAMP)) AS retry_after`, [key, limits.seconds],
    );
    return { exceeded: rows[0].attempts > limits[scope], seconds: Math.max(1, Math.ceil(Number(rows[0].retry_after))) };
  }));
  const blocked = results.filter(result => result.exceeded);
  if (blocked.length) {
    response.setHeader("Retry-After", String(Math.max(...blocked.map(result => result.seconds))));
    throw new HttpError(429, "Too many sign-in attempts. Please wait and try again.");
  }
}

/** Session authentication is entirely cookie/PostgreSQL based; identity headers are never read. */
export function createAuthHandlers({ database, config }: { database: Database; config: AppConfig }) {
  const loadSession: RequestHandler = async (request, response, next) => {
    const token = suppliedSession(request, config);
    if (!token) { next(); return; }
    const { rows } = await database.query<{ session_id: string; expires_at: Date | string; id: string; name: string; email: string }>(
      `SELECT s.id AS session_id, s.expires_at, u.id, u.name, u.email
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > CURRENT_TIMESTAMP`, [tokenHash(token)],
    );
    const row = rows[0];
    if (row) response.locals.auth = { user: { id: row.id, name: row.name, email: row.email },
      session: { id: row.session_id, tokenHash: tokenHash(token), expiresAt: new Date(row.expires_at).toISOString() },
      rawSessionToken: token, csrfToken: csrfToken(token, config) };
    else clearCookie(response, config);
    next();
  };

  const requireAuth: RequestHandler = (request, response, next) => {
    if (!response.locals.auth) throw new HttpError(401, "Please sign in to access your workspace.");
    const expectedAccount = request.get("x-daymark-account");
    if (expectedAccount && expectedAccount !== response.locals.auth.user.id) throw new HttpError(401, "Your account session changed. Refresh the app to continue.");
    next();
  };
  const verifyMutation: RequestHandler = (request, _response, next) => {
    if (unsafe(request)) {
      const site = request.get("sec-fetch-site");
      if (request.get("origin") !== config.origin || site === "cross-site" || site === "same-site") throw new HttpError(403, "This request must come from your Daymark app.");
      if (!request.is("application/json")) throw new HttpError(415, "Send this request as JSON.");
    }
    next();
  };
  const requireCsrf: RequestHandler = (request, response, next) => {
    if (unsafe(request)) {
      const context = response.locals.auth;
      if (!context) throw new HttpError(401, "Please sign in to access your workspace.");
      const provided = request.get("x-csrf-token") || "";
      if (!/^[A-Za-z0-9_-]{43}$/.test(provided) || !timingSafeEqual(Buffer.from(provided), Buffer.from(context.csrfToken))) {
        throw new HttpError(403, "Your security token is missing or expired. Refresh the app and try again.");
      }
    }
    next();
  };

  const router = Router();
  router.use(verifyMutation);
  router.use((request, response, next) => response.locals.auth ? requireCsrf(request, response, next) : next());
  router.use(json({ limit: "64kb", strict: true }));
  router.get("/session", async (_request, response) => {
    response.json(response.locals.auth ? await sessionResponse(database, response.locals.auth) : { authenticated: false });
  });
  router.post("/register", async (request, response) => {
    const input = registration.parse(request.body);
    await enforceRateLimit(database, request, response, input.email, "register", config);
    const passwordHash = await hashPassword(input.password);
    let context: AuthContext;
    try {
      context = await inTransaction(database, async client => {
        const { rows } = await client.query<PublicUser>("INSERT INTO users (id, name, email, password_hash) VALUES ($1, $2, $3, $4) RETURNING id, name, email", [randomUUID(), input.name, input.email, passwordHash]);
        const user = rows[0];
        await client.query("INSERT INTO user_preferences (user_id) VALUES ($1)", [user.id]);
        return newSession(client, user, suppliedSession(request, config), config);
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new HttpError(409, "We couldn’t create that account. Try signing in or use another email address.");
      throw error;
    }
    writeCookie(response, context.rawSessionToken, config);
    response.locals.auth = context;
    response.status(201).json(await sessionResponse(database, context));
  });
  router.post("/login", async (request, response) => {
    const input = loginInput.parse(request.body);
    await enforceRateLimit(database, request, response, input.email, "login", config);
    const { rows } = await database.query<PublicUser & { password_hash: string }>("SELECT id, name, email, password_hash FROM users WHERE email = $1", [input.email]);
    const account = rows[0];
    const valid = await verifyPassword(input.password, account?.password_hash);
    if (!account || !valid) throw new HttpError(401, "Email or password is incorrect.");
    const user: PublicUser = { id: account.id, name: account.name, email: account.email };
    const context = await inTransaction(database, async client => {
      await client.query("INSERT INTO user_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [user.id]);
      return newSession(client, user, suppliedSession(request, config), config);
    });
    writeCookie(response, context.rawSessionToken, config);
    response.locals.auth = context;
    response.json(await sessionResponse(database, context));
  });
  router.post("/logout", async (request, response) => {
    const token = suppliedSession(request, config);
    if (token) await database.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash(token)]);
    clearCookie(response, config);
    response.locals.auth = undefined;
    response.json({ authenticated: false });
  });

  const preferencesRouter = Router();
  preferencesRouter.use(json({ limit: "256kb", strict: true }));
  preferencesRouter.get("/", async (_request, response) => {
    response.json({ preferences: await readPreferences(database, response.locals.auth!.user.id) });
  });
  preferencesRouter.patch("/", async (request, response) => {
    const patch = preferencesPatch.parse(request.body);
    const userId = response.locals.auth!.user.id;
    const preferences = await inTransaction(database, async client => {
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
      const current = await readPreferences(client, userId);
      const notifiedKeys = patch.notifiedKeys ? [...new Set([...current.notifiedKeys, ...patch.notifiedKeys])].slice(-500) : current.notifiedKeys;
      const next: UserPreferences = { layout: patch.layout ?? current.layout, sort: patch.sort ?? current.sort,
        browserAlerts: patch.browserAlerts ?? current.browserAlerts, notifiedKeys };
      await client.query(`INSERT INTO user_preferences (user_id, layout, sort, browser_alerts, notified_keys) VALUES ($1, $2, $3, $4, $5::jsonb)
        ON CONFLICT (user_id) DO UPDATE SET layout = EXCLUDED.layout, sort = EXCLUDED.sort, browser_alerts = EXCLUDED.browser_alerts,
          notified_keys = EXCLUDED.notified_keys, updated_at = CURRENT_TIMESTAMP`, [userId, next.layout, next.sort, next.browserAlerts, JSON.stringify(next.notifiedKeys)]);
      return next;
    });
    response.json({ preferences });
  });
  return { loadSession, requireAuth, verifyMutation, requireCsrf, router, preferencesRouter };
}
