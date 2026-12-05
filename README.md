# Daymark task manager — Node.js backend

This package runs Daymark's Express API on Render and stores account and workspace data in PostgreSQL. The React frontend is maintained separately on the `main` branch of [task-management](https://github.com/balamuruganwebdeveloper/task-management) for a later Vercel deployment. This backend serves API routes and database readiness checks; it does not require or serve frontend build assets.

The implementation includes registration, login, revocable sessions, logout, account preferences, tasks, projects, checklists, recurring tasks, reminders, Trash/restore, bulk actions, and workspace import/export. Passwords use salted scrypt hashes, raw session tokens are not stored in the database, and account-scoped authorization is enforced on server requests.

## Requirements and commands

Use Node.js 22.13 or newer. Node.js 24 matches the runtime used to prepare this package. Build tools and test dependencies must be present during a build.

```bash
npm ci --include=dev
npm run build
npm test
```

| Command | Purpose |
| --- | --- |
| `npm run build` | Type-check the API and tests, bundle the API and migration runner into `dist/server`, and copy migration SQL. |
| `npm start` | Run the compiled API. The database must already be migrated. |
| `npm run dev` | Run the TypeScript API directly for local development. |
| `npm run db:migrate` | Apply pending application migrations with the compiled migration runner. Build first. |
| `npm test` | Run 26 HTTP integration checks against an isolated PGlite PostgreSQL engine. No Neon credentials are needed. |
| `npm run test:neon` | After building and configuring the database, run the compiled API against real Neon in a new temporary schema, test persisted auth/data across a restart, and clean up only that test schema. |

Runtime, migration, and live-test commands load `.env` and then `.env.local` if those files exist. Values injected into the process by Render take priority over both files. On Render, configure secrets in the service environment; do not commit an environment file.

## Configure PostgreSQL

The selected infrastructure target is the existing Neon organization `org-ancient-shape-98736207`, project `sweet-pine-82321356`, branch `production`. These identifiers are not credentials. Linking or deploying Neon infrastructure and obtaining its environment variables remain separate from running this API and its SQL migrations.

### Link the existing Neon project

The included `neon.ts` declares the PostgreSQL setup used by this backend. The application implements its own authentication in Express and PostgreSQL; the configuration does not enable a separate Neon Auth service. Its `auth: false` setting leaves an existing Neon Auth service unchanged.

Run these commands in this package's root after installing its dependencies:

```bash
npm i -g neon@latest
neon login
neon init -y --org-id org-ancient-shape-98736207 --project-id sweet-pine-82321356 --branch production --services postgres --no-agent-setup --no-analytics
neon deploy --no-analytics
```

If the global installation fails, replace each `neon` command with `npx neon@latest`. Complete any browser sign-in opened by the CLI. If sign-in times out, run `neon login` again before retrying the failed command.

The supported `--no-agent-setup` flag skips optional agent-plugin installation, and `--no-analytics` disables CLI analytics for these setup commands. Linking the project can succeed without authenticated access, so a successful `init` alone does not verify database access or provision services. `neon deploy` requires an authenticated session and pulls service environment variables into `.env.local`, or `.env` when that file exists. Both files and local Neon state are ignored by Git. The imported config package is needed only for infrastructure tooling; the running API uses `pg` and Node's environment-file loader.

Infrastructure setup does not apply Daymark's application migrations. After a successful deploy, confirm the selected database connection, apply the SQL migration explicitly, and run the live verification described below. No database connectivity or provisioning is implied by the presence of this configuration file.

### Connection and TLS

Set `DATABASE_URL_UNPOOLED` to the direct connection string from the intended Neon database. Both the API and migration runner prefer it over `DATABASE_URL`. A direct connection string in `DATABASE_URL` also works. This persistent Node process maintains its own bounded `pg.Pool` and uses session-level `search_path` settings, so a Neon `-pooler` hostname is rejected.

Keep `PG_SSL=verify-full`. The driver verifies the server certificate and enables SCRAM channel binding when the server offers it. A URL's SSL parameters cannot replace the application's TLS configuration. Do not disable TLS for Neon.

### Application schema

`PG_SCHEMA` defaults to `daymark`. For a first installation, use a namespace reserved for this application. Migrations create the application schema and its tables and record immutable checksums. They do not replace the database or other applications' schemas. `public`, PostgreSQL system schemas, and invalid schema identifiers are rejected.

The configured database role needs permission to create/manage the schema during migration and access its tables at runtime. Review the selected database and schema before applying the migration:

```bash
npm run build
npm run db:migrate
npm start
```

The server does not run schema changes automatically on startup. It checks the initial migration record and required relations before listening. Preserve applied SQL files; add another migration for later schema changes.

## Render web service

The two Blueprint files configure the same dedicated `daymark-api` service from the repository's `backend` branch. They use the existing Neon database through a secret connection URL and declare no Render database.

| Render setting | Value |
| --- | --- |
| Service name | `daymark-api` |
| Repository and branch | `https://github.com/balamuruganwebdeveloper/task-management`, `backend` |
| Runtime | Node.js 24 |
| Compute plan and region | `free`, `ohio` |
| Root directory | Repository root |
| Normal build command | `npm ci --include=dev && npm run build` |
| Start command | `APP_ORIGIN="${APP_ORIGIN:-$RENDER_EXTERNAL_URL}" npm start` |
| Health check path | `/readyz` |
| Automatic code deploys | Disabled with `autoDeployTrigger: 'off'` |

### Initial deployment

Use `render.setup.yaml` for the initial installation. Its build command is:

```bash
npm ci --include=dev && npm run build && npm run test:neon && APP_ORIGIN="${APP_ORIGIN:-$RENDER_EXTERNAL_URL}" npm run db:migrate
```

This first build performs the live verification in Render's build environment, then applies the application migration only if every preceding command succeeds. Render's free web service does not provide a pre-deploy command, so this is an explicit initial-installation workflow. Ordinary builds and starts do not apply migrations. See [Render's deployment stages](https://render.com/docs/deploys#build-command).

1. Publish the reviewed source and both Blueprint files to the `backend` branch.
2. Create one Blueprint using `render.setup.yaml`. Keep Blueprint auto-sync disabled separately from the service's disabled automatic code deploys. Supply `DATABASE_URL_UNPOOLED` through Render's secret configuration during initial creation. Render generates `SESSION_SECRET`.
3. Review the plan for one new free Node web service, `daymark-api`, in Ohio, with no database creation or unrelated changes. Apply that reviewed plan.
4. Check the actual build logs for successful live TLS verification, compiled-server authentication and data persistence checks, test-schema cleanup, and application migration. Then confirm the deployed `/readyz` and `/api/health` return HTTP 200.
5. Change the source path on that same Blueprint to `render.yaml`. Review and apply the update to the existing service, preserving its database URL and generated session secret. Confirm the build command is now the normal build command and that the resulting deployment is healthy.

Use the same Blueprint and service for both files. The setup file is not a second service definition to deploy independently. Keep future schema migrations as a separate reviewed deployment action; do not leave the initial live test and migration in every build. A migration that commits is not rolled back if a later service-start step fails.

### Origin before the frontend is deployed

No frontend URL is required to start the backend. When `APP_ORIGIN` is unset or empty, the start command supplies Render's documented `RENDER_EXTERNAL_URL`, the actual HTTPS URL assigned to this web service. This platform variable is available during build and runtime. The migration command in the setup build uses the same fallback. The shell performs this substitution; it is not Blueprint environment-variable interpolation. See [Render's default variables](https://render.com/docs/environment-variables#render_external_url).

The existing application validator still requires a valid exact HTTPS origin in production, and all Origin, CSRF, and cookie checks remain active. This setting permits the backend's own origin; it does not connect a future frontend. Once Vercel is deployed, an explicitly configured `APP_ORIGIN` takes precedence over the fallback.

### Environment configuration

| Variable | Value or purpose |
| --- | --- |
| `NODE_ENV` | `production` |
| `NODE_VERSION` | `24` |
| `APP_ORIGIN` | Omitted initially; the command supplies the actual Render origin. Later set the exact canonical Vercel HTTPS origin, with no path, query, or credentials. |
| `DATABASE_URL_UNPOOLED` | Secret direct Neon connection URL, supplied through Render with `sync: false`. |
| `SESSION_SECRET` | Generated by Render with `generateValue: true`; preserve it across restarts and deployments. |
| `HOST` | `0.0.0.0` |
| `PORT` | Use Render's provided value. |
| `PG_SCHEMA` | `daymark` |
| `PG_SSL` | `verify-full` |
| `PG_POOL_MAX` | `5` connections per process; fit all instances within the database's connection budget. |
| `SERVE_FRONTEND` | `false`; this export serves the API only. |
| `SESSION_TTL_DAYS` | Optional, from `1` through `30`; default `14`. |
| `TRUST_PROXY` | Leave unset until the actual trusted forwarding chain is verified. |

For the same existing service, later Blueprint syncs retain a generated secret instead of generating it again. `sync: false` values are ignored during updates, and existing variables omitted from the Blueprint are preserved. That allows a later manually configured `APP_ORIGIN` to survive a sync. Review the service identity before applying a path change, and keep secrets out of source and logs. See [Blueprint environment variables](https://render.com/docs/blueprint-spec#setting-environment-variables).

Vercel and Render both proxy requests. A guessed proxy hop count can trust forged forwarding headers; a conservative setting can group clients behind a shared proxy for IP throttling. Account-based limits still apply. Keep the default until the actual ingress path is established. Do not trust an arbitrary client-supplied `x-vercel-forwarded-for` header on a public Render endpoint.

## Connect the Vercel frontend

When the frontend is deployed, set its `RENDER_API_ORIGIN` to this service's actual public HTTPS origin, without `/api`. Its Vercel configuration forwards `/api` to the same paths on Render. Set this backend's `APP_ORIGIN` to the exact canonical frontend origin and redeploy the service so the new value takes effect. Deploy or redeploy the frontend with its backend origin configured.

Browser requests use the Vercel origin so the host-only session cookie stays first party. The proxy must preserve the actual request `Origin`, `Cookie`, CSRF token, and `X-Daymark-Account` header, and response `Set-Cookie`/no-store headers. Do not rewrite Origin to a constant value to make validation pass. Additional preview domains require an explicitly configured staging backend for authenticated testing.

Keep database credentials and `SESSION_SECRET` out of Vercel frontend variables and all `VITE_*` values. The frontend never opens a database connection.

## Local development

Copy `.env.example` to `.env`, supply a direct development database URL and a session secret, build, and migrate before starting the API. The example's `APP_ORIGIN=http://localhost:5173` matches the frontend Vite development server. Configure that frontend's `DEV_API_ORIGIN=http://127.0.0.1:3000`.

Use a development database or schema for local work. Production cookies and the production canonical origin are intentionally different from local development settings.

## Verify the release

The isolated integration suite covers authentication, cookies, CSRF/Origin checks, session revocation and expiry, account isolation, task/project operations, concurrency, transaction rollback, import validation, migration isolation, and persisted rate limits. A passing isolated test does not establish live Neon or Render connectivity.

During local preparation, `npm run build` and all 26 isolated HTTP checks passed. The local direct-Neon attempt encountered `EAI_AGAIN` under the execution environment's network restrictions. That attempt did not verify the database credentials, perform a successful live test, or establish live connectivity. The initial Render build is where the live checks must produce their own evidence; the presence of the Blueprint is not a passing test result.

`npm run test:neon` requires a real direct `.neon.tech` database endpoint with verified TLS and schema-creation permission. It claims a random `daymark_verify_*` schema, checks the actual TLS socket, migrates and starts the compiled API, exercises registration/session/project/task/preferences data, restarts the process, verifies persistence and logout revocation, then removes only the namespace it successfully created. It does not test the deployed Vercel-to-Render proxy and never uses `PG_SCHEMA` as its cleanup target.

The smoke test's child server uses loopback HTTP in development mode. Its success establishes the compiled API and live PostgreSQL path; production HTTPS cookies and the later Vercel browser flow require their own checks.

After the real service and frontend are connected:

1. Confirm Render `/readyz` and `/api/health` return HTTP 200 with `{"ok":true}`.
2. Open the frontend's `/login` page and register or log in through the frontend origin.
3. Create a project and task, edit it, refresh, and confirm the workspace persists.
4. Check that the browser's session cookie belongs to the frontend host and is Secure/HttpOnly in production.
5. Log out and verify the old session cannot read private data; sign back in and confirm saved tasks remain.
6. Verify another account cannot access the first account's workspace and API responses are uncached.

The API supports browser-based reminders while Daymark is open. Background push/email reminders and password-reset email delivery are not configured by this package.

## Source layout

| Path | Purpose |
| --- | --- |
| `node/server/` | Express API, authentication, database access, migrations, and readiness. |
| `node/shared/` | Public API response and account-preference contracts. |
| `app/` | Shared pure task/project/recurrence/backup models; no UI or framework code. |
| `node/tests/` | Isolated PostgreSQL integration suite and optional live-Neon smoke test. |
| `scripts/build.mjs` | API and migration compilation. |
| `neon.ts` | Neon infrastructure configuration for the selected existing project. |
| `render.setup.yaml` | Initial Render build with live-Neon verification and explicit first migration. |
| `render.yaml` | Normal Render deployment after setup, without automatic migrations. |

Deployment references: [Render Blueprint specification](https://render.com/docs/blueprint-spec), [Render compute plans](https://render.com/docs/compute-plans), [Render Node web services](https://render.com/docs/web-services), [Render deployment commands](https://render.com/docs/deploys), [Neon connection methods](https://neon.com/docs/connect/choose-connection), and [Neon pooling constraints](https://neon.com/docs/connect/connection-pooling).
