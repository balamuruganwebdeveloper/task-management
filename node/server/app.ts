import express, { Router, type ErrorRequestHandler, type RequestHandler } from "express";
import helmet from "helmet";
import { z } from "zod";
import { createAuthHandlers } from "./auth";
import type { AppConfig } from "./config";
import { HttpError, type Database } from "./types";
import { createWorkspaceRouter } from "./workspace-router";
import { assertDatabaseReady } from "./readiness";

/** Construct an injectable app without opening a listener or running migrations. */
export function createApp({ database, config }: { database: Database; config: AppConfig }) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);
  app.use(helmet({ contentSecurityPolicy: config.production ? undefined : false }));
  app.use("/api", (_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Pragma", "no-cache");
    response.vary("Cookie");
    next();
  });
  const health: RequestHandler = async (_request, response) => {
    response.setHeader("Cache-Control", "no-store");
    try { await assertDatabaseReady(database); response.json({ ok: true }); }
    catch { response.status(503).json({ ok: false, error: "Database is unavailable." }); }
  };
  app.get("/api/health", health);
  app.get("/readyz", health);
  const auth = createAuthHandlers({ database, config });
  app.use("/api", auth.loadSession);
  app.use("/api/auth", auth.router);
  app.use("/api/preferences", auth.requireAuth, auth.verifyMutation, auth.requireCsrf, auth.preferencesRouter);
  const workspace = Router();
  workspace.use((request, _response, next) => /^\/(?:tasks|projects|workspace)(?:\/|$)/.test(request.path) ? next() : next("router"));
  workspace.use(auth.requireAuth, auth.verifyMutation, auth.requireCsrf, createWorkspaceRouter({ database }));
  app.use("/api", workspace);
  app.use("/api", (_request, response) => { response.status(404).json({ error: "This API route does not exist." }); });
  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (response.headersSent) { next(error); return; }
    if (error instanceof HttpError) { response.status(error.status).json({ error: error.message }); return; }
    if (error instanceof z.ZodError) { response.status(400).json({ error: error.issues[0]?.message || "Please check the request details." }); return; }
    if (error?.type === "entity.too.large") { response.status(413).json({ error: "The request is too large." }); return; }
    if (error?.type === "entity.parse.failed") { response.status(400).json({ error: "The request must contain valid JSON." }); return; }
    console.error("An API request failed.", error instanceof Error ? error.name : "UnknownError");
    response.status(500).json({ error: "We couldn’t complete that request. Please try again." });
  };
  app.use(errors);
  return app;
}
