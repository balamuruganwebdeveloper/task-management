# Daymark task manager — frontend

Daymark is a React and TypeScript task manager with account registration, login, logout, projects, board/list/calendar views, recurring tasks, checklists, reminders, Trash and restore, bulk actions, and workspace import/export.

This repository contains the **frontend for Vercel**. The existing **Node.js API on Render** handles authentication and stores application data in PostgreSQL. All browser API requests use the frontend's `/api` path, which Vercel forwards to Render.

## Requirements

- Node.js 22.13 or newer; Node.js 24 is recommended.
- npm and the committed `package-lock.json`.
- A running compatible Daymark API to sign in and use saved data.

## Install and build

```bash
npm ci
npm run build
```

`npm run build` checks TypeScript and builds the production frontend into `dist/`. It does not connect to PostgreSQL or deploy either host. Run `npm run typecheck` for the type check alone.

## Local development

```bash
DEV_API_ORIGIN=http://127.0.0.1:3000 npm run dev
```

Open `http://localhost:5173`. Vite forwards `/api` requests to `DEV_API_ORIGIN`; when it is omitted, it uses `RENDER_API_ORIGIN`, then `http://127.0.0.1:3000`. Both settings accept an origin without a path, query string, or credentials. Private local environment files are ignored by Git.

The development backend must be configured for the browser origin `http://localhost:5173`, with its development cookie settings. The production Render backend is normally configured for the production Vercel origin and will correctly reject mutations from a different origin. Use a separate development API for local work; the proxy preserves the browser's actual `Origin` and does not bypass CSRF checks.

For a local preview of the production build:

```bash
DEV_API_ORIGIN=http://127.0.0.1:3000 npm run preview
```

The preview runs at `http://localhost:4173`; configure the development backend's allowed origin accordingly. These servers are for local development and inspection. Vercel serves the production build.

## Deploy the frontend to the existing Vercel project

Connect this repository to the Vercel project and use its root directory. Set **`RENDER_API_ORIGIN`** in Vercel's environment settings for the deployment being built:

```text
RENDER_API_ORIGIN=https://your-existing-api.onrender.com
```

Use the actual Render service origin and omit `/api`. This is a public service address. A missing or invalid value stops Vercel configuration evaluation instead of shipping a frontend with a broken API destination.

The committed `vercel.ts` specifies the deployment settings:

| Setting | Value |
| --- | --- |
| Framework | Vite |
| Install command | `npm ci --include=dev` |
| Build command | `npm run build` |
| Output directory | `dist` |
| API rewrite | `/api/:path*` → `RENDER_API_ORIGIN/api/:path*` |
| Frontend routes | `/`, `/login`, `/register`, `/logout`, `/app` |

The config also handles `/api` itself, disables API caching, adds frontend security headers, and caches fingerprinted assets. Unknown API routes remain API errors; there is no catch-all rewrite that replaces them with HTML. Vercel evaluates `vercel.ts` at build time, so changing the API origin requires a new deployment. Do not add a conflicting `vercel.json`. See [Vercel programmatic configuration](https://vercel.com/docs/project-configuration/vercel-ts) and [external rewrites](https://vercel.com/docs/routing/rewrites).

Choose one canonical production frontend origin. On Render, set the backend's **`APP_ORIGIN`** to that exact HTTPS origin, for example `https://your-app.vercel.app` or your custom domain. Additional Vercel preview domains need an explicitly configured staging backend if they must support authenticated testing.

### Backend configuration stays on Render

The Node API and its migration/deployment files are maintained separately from this frontend repository. Configure its PostgreSQL connection, `SESSION_SECRET`, schema, and other backend settings on Render. Never place database passwords or session secrets in Vercel frontend environment variables, `VITE_*` variables, source files, or browser storage.

The frontend expects the backend to provide:

| API group | Use |
| --- | --- |
| `/api/auth/session`, `/api/auth/register`, `/api/auth/login`, `/api/auth/logout` | Session and account lifecycle. |
| `/api/preferences` | Saved layout, sort, and notification preferences. |
| `/api/tasks`, task IDs, `/api/tasks/bulk`, `/api/tasks/sample` | Tasks, status updates, recurrence, Trash, and sample data. |
| `/api/projects` and project IDs | Project management and archives. |
| `/api/workspace/import` | Import preview and apply. |

The backend must preserve the host-only session cookie through the proxy and validate mutation Origins, CSRF tokens, and the `X-Daymark-Account` binding. The frontend sends credentials on same-origin requests and does not store an authentication token in local storage. Password hashing, session revocation, authorization, and PostgreSQL persistence are backend responsibilities.

## Verify after deployment

1. Open `/login` directly on the canonical Vercel domain and refresh it.
2. Register or log in, create a project and task, and refresh to confirm persistence.
3. Check that browser API requests use the frontend domain's `/api` path and that the session cookie belongs to that domain.
4. Log out, confirm access to saved tasks ends, and sign back in to verify the saved workspace.
5. Check that another account cannot see the first account's workspace, and that API responses remain uncached.

A successful frontend build validates compilation and packaging. Hosted login, logout, cookies, and PostgreSQL persistence require these checks with the actual Render backend and production domains.

## Source layout

| Path | Purpose |
| --- | --- |
| `src/web/` | Account screens, session lifecycle, and application entry. |
| `src/app/` | Task manager UI, styles, models, recurrence, and backup helpers. |
| `src/shared/` | API response and preference types. |
| `public/` | Static favicon. |
| `index.html` | Vite HTML entry. |
| `vercel.ts` | Production routing and response headers. |
| `vite.config.ts` | Local API proxy and production build configuration. |

Reminders run while Daymark is open. Browser notification permission is specific to each browser and origin. Background push/email reminders and password-reset email are not included in this frontend.
