import { Router, json, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import { z } from "zod";
import { BackupValidationError, MAX_BACKUP_BYTES } from "../../app/backup-model";
import type { Database } from "./types";
import { withWorkspace, type WorkspaceStore } from "./workspace";
import { WorkspaceError } from "./workspace-validation";

/** Mounted at /api only after the Node session and unsafe-method CSRF middleware. */
export function createWorkspaceRouter({ database }: { database: Database }): Router {
  const router = Router();
  router.use((_request, response, next) => { response.setHeader("Cache-Control", "no-store"); next(); });
  router.use(json({ limit: MAX_BACKUP_BYTES + 16 * 1024, strict: true }));

  function endpoint(operation: (workspace: WorkspaceStore, request: Request) => Promise<unknown>, successStatus = 200): RequestHandler {
    return async (request, response, next) => {
      try {
        const userId = response.locals.auth?.user.id;
        if (!userId) throw new WorkspaceError(401, "Please sign in to open your workspace.");
        const result = await withWorkspace(database, userId, workspace => operation(workspace, request));
        response.status(successStatus).json(result);
      } catch (error) { next(error); }
    };
  }

  router.get("/tasks", endpoint(workspace => workspace.readWorkspace()));
  router.post("/tasks", endpoint((workspace, request) => workspace.createTask(request.body), 201));
  router.post("/tasks/bulk", endpoint((workspace, request) => workspace.bulk(request.body)));
  router.post("/tasks/sample", endpoint((workspace, request) => workspace.addSamples(request.body), 201));
  router.delete("/tasks/sample", endpoint(workspace => workspace.clearSamples()));
  router.patch("/tasks/:id", endpoint((workspace, request) => workspace.mutateTask(request.params.id, request.body)));
  router.delete("/tasks/:id", endpoint((workspace, request) => workspace.mutateTask(request.params.id, request.body, true)));
  router.get("/projects", endpoint(async workspace => ({ projects: await workspace.readProjects() })));
  router.post("/projects", endpoint((workspace, request) => workspace.createProject(request.body), 201));
  router.patch("/projects/:id", endpoint((workspace, request) => workspace.patchProject(request.params.id, request.body)));
  router.post("/workspace/import", endpoint((workspace, request) => workspace.importBackup(request.body)));

  const errors: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) { next(error); return; }
    if (error instanceof WorkspaceError || error instanceof BackupValidationError) {
      response.status(error.status).json({ error: error.message }); return;
    }
    if (error instanceof z.ZodError) {
      response.status(400).json({ error: error.issues[0]?.message || "Please check the submitted details." }); return;
    }
    const details = error && typeof error === "object" ? error as { code?: unknown; type?: unknown; status?: unknown } : {};
    if (details.type === "entity.too.large" || details.status === 413) {
      response.status(413).json({ error: "This request is too large. Choose a backup no larger than 2 MB." }); return;
    }
    if (details.type === "entity.parse.failed" || error instanceof SyntaxError) {
      response.status(400).json({ error: "The request is not valid JSON. Please check it and try again." }); return;
    }
    if (details.code === "23505" || details.code === "23503" || details.code === "40001" || details.code === "40P01") {
      response.status(409).json({ error: "The change conflicts with stored data. Refresh your workspace or review the backup again before trying once more." }); return;
    }
    if (details.code === "23514" || details.code === "22P02" || details.code === "22001" || details.code === "22003") {
      response.status(400).json({ error: "Some record details are not valid. Check the values and try again." }); return;
    }
    console.error("Workspace request failed", { name: error instanceof Error ? error.name : "Unknown error", code: typeof details.code === "string" ? details.code : undefined });
    response.status(500).json({ error: "We couldn’t complete that change. Refresh your workspace before trying again." });
  };
  router.use(errors);
  return router;
}
