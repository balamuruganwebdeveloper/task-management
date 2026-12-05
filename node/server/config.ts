import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import type { PoolConfig } from "pg";

export type AppConfig = {
  environment: string;
  production: boolean;
  origin: string;
  sessionSecret: string;
  sessionTtlSeconds: number;
  cookieName: string;
  host: string;
  port: number;
  trustProxy: number | false;
  serveFrontend: boolean;
  pgSchema: string;
  pool: PoolConfig;
};

function integer(value: string | undefined, fallback: number, minimum: number, maximum: number, name: string): number {
  if (value === undefined || value === "") return fallback;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be an integer.`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) throw new Error(`${name} must be between ${minimum} and ${maximum}.`);
  return parsed;
}

export function validateSchema(schema: string): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) || schema.startsWith("pg_") || schema === "information_schema" || schema === "public") {
    throw new Error("PG_SCHEMA must be a dedicated lowercase SQL identifier, up to 63 characters; public and PostgreSQL system schemas are not allowed.");
  }
  return schema;
}

function certificate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const pem = value.includes("-----BEGIN CERTIFICATE-----") ? value.replaceAll("\\n", "\n") : readFileSync(value, "utf8");
  if (pem.length > 1024 * 1024 || !pem.includes("-----BEGIN CERTIFICATE-----")) throw new Error("PGSSL_CA must contain a PEM certificate or name a PEM certificate file.");
  return pem;
}

function boolean(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined || value === "") return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be true or false.`);
}

/** Read explicit Node/PostgreSQL configuration; never consult Cloudflare/D1 bindings. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const environment = env.NODE_ENV || "development";
  const production = environment === "production";
  if (production && !env.APP_ORIGIN) throw new Error("APP_ORIGIN is required in production.");
  let originUrl: URL;
  try { originUrl = new URL(env.APP_ORIGIN || "http://localhost:3000"); }
  catch { throw new Error("APP_ORIGIN must be a valid HTTP(S) origin."); }
  if (!["http:", "https:"].includes(originUrl.protocol) || originUrl.username || originUrl.password || originUrl.pathname !== "/" || originUrl.search || originUrl.hash) {
    throw new Error("APP_ORIGIN must contain only the scheme, host, and optional port.");
  }
  if (production && originUrl.protocol !== "https:") throw new Error("APP_ORIGIN must use HTTPS in production.");
  const sessionSecret = env.SESSION_SECRET || (!production ? randomBytes(48).toString("base64url") : "");
  if (Buffer.byteLength(sessionSecret, "utf8") < 32) throw new Error("SESSION_SECRET must contain at least 32 bytes; configure a stable random secret in production.");
  const pgSchema = validateSchema(env.PG_SCHEMA || "daymark");
  const sslMode = env.PG_SSL || "verify-full";
  if (!["verify-full", "disable"].includes(sslMode)) throw new Error("PG_SSL must be verify-full or disable. Use disable only for an explicitly private database connection.");

  let connection: Pick<PoolConfig, "host" | "port" | "database" | "user" | "password">;
  // Neon supplies both URLs. This persistent pg pool needs direct sessions:
  // search_path and statement_timeout must not leak across transaction pooling.
  const databaseUrl = env.DATABASE_URL_UNPOOLED || env.DATABASE_URL;
  if (databaseUrl) {
    let url: URL;
    try { url = new URL(databaseUrl); } catch { throw new Error("DATABASE_URL_UNPOOLED or DATABASE_URL must be a valid PostgreSQL URL."); }
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username || url.pathname.length < 2 || url.hash) throw new Error("DATABASE_URL must identify a PostgreSQL host, user, and database.");
    if (url.searchParams.has("sslcert") || url.searchParams.has("sslkey") || url.searchParams.has("sslrootcert")) throw new Error("Configure PostgreSQL TLS using PG_SSL and PGSSL_CA rather than URL certificate parameters.");
    if (url.searchParams.get("sslmode") === "disable" && env.PG_SSL !== "disable") throw new Error("Set PG_SSL=disable explicitly for a private database; URL parameters cannot disable verified TLS.");
    // Extract connection fields instead of passing connectionString to pg: URL
    // sslmode/options must never replace verified TLS or our dedicated schema.
    try {
      connection = { host: url.hostname.replace(/^\[|\]$/g, ""), port: integer(url.port || undefined, 5432, 1, 65535, "Database port"),
        user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: decodeURIComponent(url.pathname.slice(1)) };
    } catch { throw new Error("DATABASE_URL contains invalid connection fields."); }
  } else {
    if (!env.PGHOST || !env.PGDATABASE || !env.PGUSER || env.PGPASSWORD === undefined) throw new Error("Configure DATABASE_URL or explicit PGHOST, PGDATABASE, PGUSER, and PGPASSWORD. This server requires PostgreSQL.");
    connection = { host: env.PGHOST, port: integer(env.PGPORT, 5432, 1, 65535, "PGPORT"), database: env.PGDATABASE, user: env.PGUSER, password: env.PGPASSWORD };
  }
  const neonHost = connection.host?.toLowerCase().endsWith(".neon.tech");
  if (neonHost && connection.host?.split(".")[0].endsWith("-pooler")) {
    throw new Error("Use Neon's direct connection in DATABASE_URL_UNPOOLED (or DATABASE_URL). This backend requires stable PostgreSQL sessions.");
  }
  if (neonHost && sslMode === "disable") throw new Error("Neon requires verified TLS. Set PG_SSL=verify-full.");
  let ca: string | undefined;
  try { ca = certificate(env.PGSSL_CA); } catch { throw new Error("PGSSL_CA could not be read as a PEM certificate or certificate file."); }
  if (sslMode === "disable" && ca) throw new Error("PGSSL_CA cannot be used when PG_SSL=disable.");
  const trustProxy = env.TRUST_PROXY === undefined || env.TRUST_PROXY === "" ? false : integer(env.TRUST_PROXY, 0, 0, 10, "TRUST_PROXY");
  return {
    environment, production, origin: originUrl.origin, sessionSecret,
    sessionTtlSeconds: integer(env.SESSION_TTL_DAYS, 14, 1, 30, "SESSION_TTL_DAYS") * 86400,
    cookieName: production ? "__Host-daymark_session" : "daymark_session",
    host: env.HOST || "0.0.0.0", port: integer(env.PORT, 3000, 1, 65535, "PORT"), trustProxy, pgSchema,
    serveFrontend: boolean(env.SERVE_FRONTEND, true, "SERVE_FRONTEND"),
    pool: { ...connection, ssl: sslMode === "disable" ? false : { rejectUnauthorized: true, ...(ca ? { ca } : {}) },
      enableChannelBinding: true,
      options: `-c search_path=${pgSchema},pg_catalog`, application_name: "daymark",
      max: integer(env.PG_POOL_MAX, 5, 1, 50, "PG_POOL_MAX"), connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000,
      statement_timeout: 30000, query_timeout: 35000,
    },
  };
}
