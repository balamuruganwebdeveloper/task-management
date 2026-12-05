import { randomUUID } from "node:crypto";
import type { Database, DatabaseClient } from "./types";
import type { WorkspaceResponse } from "../shared/contracts";
import type { Project, ProjectDraft } from "../../app/project-model";
import { sampleProjects } from "../../app/project-model";
import type { Task, TaskDraft } from "../../app/task-model";
import { sampleTasks } from "../../app/task-model";
import { nextOccurrenceDate, shiftedReminder } from "../../app/recurrence";
import { parseWorkspaceBackup } from "../../app/backup-model";
import { buildImportPlan } from "../../app/backup-plan";
import {
  WorkspaceError, bulkSchema, createProjectSchema, createTaskSchema, deleteTaskSchema, importSchema,
  patchProjectSchema, patchTaskSchema, projectFields, projectNameKey, sampleSchema, taskFields, uuidSchema, validateSchedule,
} from "./workspace-validation";

type TaskRecord = Task & { canonicalProjectName: string; projectArchivedAt: string | null };
const PROJECT_COLUMNS = `id, name, description, color, target_date AS "targetDate", created_at AS "createdAt", updated_at AS "updatedAt", archived_at AS "archivedAt", version`;
const TASK_SELECT = `SELECT t.id, t.title, t.description, t.status, t.priority, t.project,
  t.project_id AS "projectId", t.due_date AS "dueDate", t.created_at AS "createdAt", t.updated_at AS "updatedAt",
  t.completed_at AS "completedAt", t.deleted_at AS "deletedAt", t.version, t.is_sample AS "isSample", t.subtasks,
  t.recurrence, t.repeat_anchor_day AS "repeatAnchorDay", t.generated_from AS "generatedFrom",
  t.reminder_at AS "reminderAt", t.reminder_dismissed_at AS "reminderDismissedAt",
  p.name AS "canonicalProjectName", p.archived_at AS "projectArchivedAt"
  FROM tasks t JOIN projects p ON p.id = t.project_id AND p.user_id = t.user_id`;
const conflict = "This task or project changed. Refresh your workspace and try again.";
const bulkConflict = "One or more selected tasks changed or are unavailable for this action. Refresh and select them again. No tasks were changed.";

function storedTask(record: TaskRecord): Task {
  const { canonicalProjectName: _name, projectArchivedAt: _archived, ...task } = record;
  return task;
}
function publicTask(record: TaskRecord): Task { return { ...storedTask(record), project: record.canonicalProjectName }; }
function chunks<T>(rows: T[], size = 50): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < rows.length; index += size) result.push(rows.slice(index, index + size));
  return result;
}

/**
 * Every workspace operation uses this one client and owner-row lock. Reads and
 * import previews participate too, so they observe one consistent workspace.
 */
export async function withWorkspace<T>(database: Database, userId: string, operation: (workspace: WorkspaceStore) => Promise<T>): Promise<T> {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const owner = await client.query<{ id: string }>("SELECT id FROM users WHERE id = $1::uuid FOR UPDATE", [userId]);
    if (!owner.rows.length) throw new WorkspaceError(401, "Please sign in again to open your workspace.");
    const result = await operation(new WorkspaceStore(client, userId));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* Preserve the original failure. */ }
    throw error;
  } finally { client.release(); }
}

/** Use only inside withWorkspace; this class never acquires a second connection. */
export class WorkspaceStore {
  constructor(private readonly client: DatabaseClient, private readonly userId: string) {}

  async readProjects(): Promise<Project[]> {
    return (await this.client.query<Project>(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE user_id = $1::uuid ORDER BY created_at, name, id`, [this.userId])).rows;
  }

  async readWorkspace(): Promise<WorkspaceResponse> {
    const projects = await this.readProjects();
    const records = (await this.client.query<TaskRecord>(`${TASK_SELECT} WHERE t.user_id = $1::uuid ORDER BY t.created_at DESC, t.id`, [this.userId])).rows;
    const tasks = records.map(publicTask);
    return {
      projects, tasks: tasks.filter(task => task.deletedAt === null),
      trash: tasks.filter(task => task.deletedAt !== null).sort((a, b) => b.deletedAt!.localeCompare(a.deletedAt!)),
      canAddSamples: tasks.length === 0,
    };
  }

  private async project(id: string): Promise<Project | null> {
    return (await this.client.query<Project>(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE user_id = $1::uuid AND id = $2::uuid`, [this.userId, id])).rows[0] ?? null;
  }

  private async task(id: string): Promise<TaskRecord | null> {
    return (await this.client.query<TaskRecord>(`${TASK_SELECT} WHERE t.user_id = $1::uuid AND t.id = $2::uuid`, [this.userId, id])).rows[0] ?? null;
  }

  private async taskResult(id: string): Promise<{ task: Task; nextTask: Task | null }> {
    const record = await this.task(id);
    if (!record) throw new WorkspaceError(404, "That task is not available in your workspace.");
    const next = (await this.client.query<TaskRecord>(`${TASK_SELECT} WHERE t.user_id = $1::uuid AND t.generated_from = $2::uuid AND t.deleted_at IS NULL`, [this.userId, id])).rows[0];
    return { task: publicTask(record), nextTask: next ? publicTask(next) : null };
  }

  private async insertProjects(records: Project[]): Promise<void> {
    for (const batch of chunks(records)) {
      const rows = batch.map(project => ({
        id: project.id, user_id: this.userId, name: project.name, name_key: projectNameKey(project.name),
        description: project.description, color: project.color, target_date: project.targetDate,
        created_at: project.createdAt, updated_at: project.updatedAt, archived_at: project.archivedAt, version: project.version,
      }));
      await this.client.query(`INSERT INTO projects (id, user_id, name, name_key, description, color, target_date, created_at, updated_at, archived_at, version)
        SELECT id, user_id, name, name_key, description, color, target_date, created_at, updated_at, archived_at, version
        FROM jsonb_to_recordset($1::jsonb) AS incoming(id uuid, user_id uuid, name text, name_key text, description text, color text,
          target_date text, created_at text, updated_at text, archived_at text, version integer)`, [JSON.stringify(rows)]);
    }
  }

  private async insertTasks(records: Task[]): Promise<void> {
    for (const batch of chunks(records)) {
      const rows = batch.map(task => ({
        id: task.id, user_id: this.userId, title: task.title, description: task.description, status: task.status, priority: task.priority,
        project: task.project, project_id: task.projectId, due_date: task.dueDate, created_at: task.createdAt, updated_at: task.updatedAt,
        completed_at: task.completedAt, deleted_at: task.deletedAt, version: task.version, is_sample: task.isSample, subtasks: task.subtasks,
        recurrence: task.recurrence, repeat_anchor_day: task.repeatAnchorDay, generated_from: task.generatedFrom,
        reminder_at: task.reminderAt, reminder_dismissed_at: task.reminderDismissedAt,
      }));
      await this.client.query(`INSERT INTO tasks (id, user_id, title, description, status, priority, project, project_id, due_date,
          created_at, updated_at, completed_at, deleted_at, version, is_sample, subtasks, recurrence, repeat_anchor_day, generated_from, reminder_at, reminder_dismissed_at)
        SELECT id, user_id, title, description, status, priority, project, project_id, due_date,
          created_at, updated_at, completed_at, deleted_at, version, is_sample, subtasks, recurrence, repeat_anchor_day, generated_from, reminder_at, reminder_dismissed_at
        FROM jsonb_to_recordset($1::jsonb) AS incoming(id uuid, user_id uuid, title text, description text, status text, priority text,
          project text, project_id uuid, due_date text, created_at text, updated_at text, completed_at text, deleted_at text,
          version integer, is_sample boolean, subtasks jsonb, recurrence text, repeat_anchor_day integer, generated_from uuid,
          reminder_at text, reminder_dismissed_at text)`, [JSON.stringify(rows)]);
    }
  }

  private async writeTask(task: Task, previousVersion: number): Promise<void> {
    const result = await this.client.query(`UPDATE tasks SET title=$4, description=$5, status=$6, priority=$7, project=$8, project_id=$9::uuid,
      due_date=$10, created_at=$11, updated_at=$12, completed_at=$13, deleted_at=$14, version=$15, is_sample=$16,
      subtasks=$17::jsonb, recurrence=$18, repeat_anchor_day=$19, generated_from=$20::uuid, reminder_at=$21, reminder_dismissed_at=$22
      WHERE user_id=$1::uuid AND id=$2::uuid AND version=$3`, [
      this.userId, task.id, previousVersion, task.title, task.description, task.status, task.priority, task.project, task.projectId,
      task.dueDate, task.createdAt, task.updatedAt, task.completedAt, task.deletedAt, task.version, task.isSample,
      JSON.stringify(task.subtasks), task.recurrence, task.repeatAnchorDay, task.generatedFrom, task.reminderAt, task.reminderDismissedAt,
    ]);
    if (result.rowCount !== 1) throw new WorkspaceError(409, conflict);
  }

  private newProject(draft: ProjectDraft, id: string = randomUUID()): Project {
    const now = new Date().toISOString();
    return { ...draft, id, createdAt: now, updatedAt: now, archivedAt: null, version: 1 };
  }

  private async findOrCreateProject(name: string, initial?: Omit<ProjectDraft, "name">): Promise<Project> {
    const cleanName = projectFields.shape.name.parse(name);
    let project = (await this.client.query<Project>(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE user_id=$1::uuid AND name_key=$2`, [this.userId, projectNameKey(cleanName)])).rows[0];
    if (!project) {
      const key = projectNameKey(cleanName);
      project = this.newProject({ name: cleanName, description: "", color: key === "personal" ? "coral" : key === "learning" ? "blue" : "violet", targetDate: null, ...initial });
      await this.insertProjects([project]);
    }
    if (project.archivedAt !== null) throw new WorkspaceError(409, "That project is archived. Restore the project before adding or editing its tasks.");
    return project;
  }

  private async resolveTaskProject(input: { projectId?: string | null; project?: string }, current?: TaskRecord): Promise<Project> {
    let project: Project | null;
    if (input.projectId == null && current && (input.project === undefined || input.project === current.project)) {
      project = current.projectId ? await this.project(current.projectId) : await this.findOrCreateProject(current.project);
    } else if (input.projectId) project = await this.project(input.projectId);
    else project = await this.findOrCreateProject(input.project ?? current?.project ?? "Personal");
    if (!project) throw new WorkspaceError(404, "That project is not available in your workspace.");
    if (project.archivedAt !== null) throw new WorkspaceError(409, "That project is archived. Restore it before adding or editing tasks.");
    return project;
  }

  async createProject(body: unknown): Promise<{ project: Project }> {
    const { id, ...draft } = createProjectSchema.parse(body);
    const existing = await this.project(id);
    if (existing) return { project: existing };
    const project = this.newProject(draft, id);
    await this.insertProjects([project]);
    return { project };
  }

  async patchProject(rawId: unknown, body: unknown): Promise<{ project: Project }> {
    const id = uuidSchema.parse(rawId);
    const { version, archived, ...fields } = patchProjectSchema.parse(body);
    const current = await this.project(id);
    if (!current) throw new WorkspaceError(404, "That project is not available in your workspace.");
    if (version !== current.version) throw new WorkspaceError(409, conflict);
    const now = new Date().toISOString();
    const project: Project = { ...current, ...fields, version: current.version + 1, updatedAt: now,
      archivedAt: archived === undefined ? current.archivedAt : archived ? current.archivedAt ?? now : null };
    const result = await this.client.query(`UPDATE projects SET name=$4, name_key=$5, description=$6, color=$7, target_date=$8,
      updated_at=$9, archived_at=$10, version=$11 WHERE user_id=$1::uuid AND id=$2::uuid AND version=$3`,
    [this.userId, id, version, project.name, projectNameKey(project.name), project.description, project.color, project.targetDate, project.updatedAt, project.archivedAt, project.version]);
    if (result.rowCount !== 1) throw new WorkspaceError(409, conflict);
    return { project };
  }

  private newTask(draft: TaskDraft, id: string): Task {
    const now = new Date().toISOString();
    return { ...draft, id, createdAt: now, updatedAt: now, completedAt: draft.status === "done" ? now : null,
      deletedAt: null, version: 1, isSample: false, subtasks: draft.status === "done" ? draft.subtasks.map(subtask => ({ ...subtask, done: true })) : draft.subtasks,
      repeatAnchorDay: draft.dueDate ? Number(draft.dueDate.slice(8)) : null, generatedFrom: null, reminderDismissedAt: null };
  }

  /** Deleted occurrences still occupy their parent link, so reopening never duplicates a child. */
  private async spawnNext(parent: Task): Promise<Task | null> {
    if (!parent.dueDate || parent.recurrence === "none") return null;
    const existing = await this.client.query<{ id: string }>("SELECT id FROM tasks WHERE user_id=$1::uuid AND generated_from=$2::uuid", [this.userId, parent.id]);
    if (existing.rows.length) return null;
    const dueDate = nextOccurrenceDate(parent.dueDate, parent.recurrence, parent.repeatAnchorDay);
    if (!dueDate) return null;
    const next: Task = { ...parent, id: randomUUID(), status: "todo", dueDate, createdAt: parent.updatedAt, updatedAt: parent.updatedAt,
      completedAt: null, deletedAt: null, version: 1, subtasks: parent.subtasks.map(subtask => ({ ...subtask, done: false })),
      generatedFrom: parent.id, reminderAt: shiftedReminder(parent.reminderAt, parent.dueDate, dueDate), reminderDismissedAt: null };
    await this.insertTasks([next]);
    return next;
  }

  async createTask(body: unknown): Promise<{ task: Task; nextTask: Task | null }> {
    const input = validateSchedule(createTaskSchema.parse(body));
    if (await this.task(input.id)) return this.taskResult(input.id);
    const project = await this.resolveTaskProject(input);
    const record = this.newTask({ ...input, projectId: project.id, project: project.name }, input.id);
    await this.insertTasks([record]);
    if (record.status === "done") await this.spawnNext(record);
    return this.taskResult(record.id);
  }

  async mutateTask(rawId: unknown, body: unknown, remove = false): Promise<{ task: Task; nextTask: Task | null }> {
    const id = uuidSchema.parse(rawId);
    const patch = remove ? deleteTaskSchema.parse(body) : patchTaskSchema.parse(body);
    const current = await this.task(id);
    if (!current) throw new WorkspaceError(404, "That task is not available in your workspace.");
    if (current.version !== patch.version) throw new WorkspaceError(409, conflict);
    const { version: _version, restore = false, dismissReminder, ...fields } = patch as ReturnType<typeof patchTaskSchema.parse>;
    if (restore && (Object.keys(fields).length || dismissReminder !== undefined)) throw new WorkspaceError(400, "Restore the task first, then edit its details. Restoring preserves its project.");
    if (!remove && !restore && current.deletedAt !== null) throw new WorkspaceError(409, "Restore this task from Trash before editing it.");
    const original = storedTask(current);
    let merged: Task | TaskDraft = original;
    if (!remove && !restore) {
      if (current.projectArchivedAt !== null) throw new WorkspaceError(409, "Restore this task’s archived project before editing its tasks.");
      const project = await this.resolveTaskProject(fields, current);
      merged = validateSchedule(taskFields.parse({ ...original, ...fields, projectId: project.id, project: project.name }));
      if (merged.reminderAt && original.reminderAt && Date.parse(merged.reminderAt) === Date.parse(original.reminderAt)) merged.reminderAt = original.reminderAt;
    }
    const now = new Date().toISOString();
    const record: Task = { ...original, ...merged, version: original.version + 1, updatedAt: now,
      deletedAt: remove ? now : restore ? null : original.deletedAt,
      completedAt: remove || restore ? original.completedAt : merged.status === "done" ? original.completedAt ?? now : null,
      subtasks: remove || restore ? original.subtasks : merged.status === "done" ? merged.subtasks.map(subtask => ({ ...subtask, done: true })) : merged.subtasks,
      repeatAnchorDay: merged.dueDate !== original.dueDate || merged.recurrence !== original.recurrence ? merged.dueDate ? Number(merged.dueDate.slice(8)) : null : original.repeatAnchorDay,
      reminderDismissedAt: dismissReminder ? now : merged.reminderAt !== original.reminderAt ? null : original.reminderDismissedAt,
    };
    await this.writeTask(record, original.version);
    if (!remove && !restore && original.status !== "done" && record.status === "done") await this.spawnNext(record);
    return this.taskResult(id);
  }

  async addSamples(body: unknown): Promise<WorkspaceResponse> {
    const { today } = sampleSchema.parse(body);
    if ((await this.client.query("SELECT id FROM tasks WHERE user_id=$1::uuid LIMIT 1", [this.userId])).rows.length) throw new WorkspaceError(409, "Sample tasks are available in a brand-new workspace.");
    const projectMap = new Map<string, Project>();
    for (const sample of sampleProjects(today)) {
      const draft = projectFields.parse(sample);
      projectMap.set(sample.name, await this.findOrCreateProject(draft.name, { description: draft.description, color: draft.color, targetDate: draft.targetDate }));
    }
    const records = sampleTasks(today).map(sample => {
      const project = projectMap.get(sample.project)!;
      const draft = validateSchedule(taskFields.parse({ ...sample, projectId: project.id, project: project.name }));
      return { ...this.newTask(draft, randomUUID()), isSample: true };
    });
    await this.insertTasks(records);
    return this.readWorkspace();
  }

  async clearSamples(): Promise<WorkspaceResponse & { ok: true }> {
    const now = new Date().toISOString();
    await this.client.query("UPDATE tasks SET deleted_at=$2, updated_at=$2, version=version+1 WHERE user_id=$1::uuid AND is_sample=TRUE AND deleted_at IS NULL", [this.userId, now]);
    return { ok: true, ...await this.readWorkspace() };
  }

  async bulk(body: unknown) {
    const { items, action } = bulkSchema.parse(body);
    const records = (await this.client.query<TaskRecord>(`${TASK_SELECT} WHERE t.user_id=$1::uuid AND t.id=ANY($2::uuid[])`, [this.userId, items.map(item => item.id)])).rows;
    const byId = new Map(records.map(record => [record.id, record]));
    if (records.length !== items.length) throw new WorkspaceError(409, bulkConflict);
    for (const item of items) {
      const record = byId.get(item.id)!;
      if (record.version !== item.version || (action.type === "restore" ? record.deletedAt === null : record.deletedAt !== null)) throw new WorkspaceError(409, bulkConflict);
      if (action.type !== "delete" && action.type !== "restore" && record.projectArchivedAt !== null) throw new WorkspaceError(409, bulkConflict);
    }
    const target = action.type === "move" ? await this.project(action.projectId) : null;
    if (action.type === "move" && (!target || target.archivedAt !== null)) throw new WorkspaceError(409, "Choose an active project in your workspace. No tasks were changed.");
    const now = new Date().toISOString();
    const changes: { original: Task; next: Task }[] = [];
    for (const item of items) {
      const record = byId.get(item.id)!;
      const original = storedTask(record);
      let fields: Partial<Task>;
      switch (action.type) {
        case "status":
          if (original.status === action.status) continue;
          fields = { status: action.status, completedAt: action.status === "done" ? original.completedAt ?? now : null,
            ...(action.status === "done" ? { subtasks: original.subtasks.map(subtask => ({ ...subtask, done: true })) } : {}) };
          break;
        case "priority": if (original.priority === action.priority) continue; fields = { priority: action.priority }; break;
        case "move": if (original.projectId === action.projectId) continue; fields = { projectId: target!.id, project: target!.name }; break;
        case "delete": fields = { deletedAt: now }; break;
        case "restore": fields = { deletedAt: null }; break;
      }
      const next: Task = { ...original, ...(action.type === "delete" || action.type === "restore" ? {} : { project: record.canonicalProjectName }),
        ...fields, version: original.version + 1, updatedAt: now };
      changes.push({ original, next });
    }
    for (const change of changes) await this.writeTask(change.next, change.original.version);
    const nextTaskIds: string[] = [];
    if (action.type === "status" && action.status === "done") {
      for (const change of changes) { const next = await this.spawnNext(change.next); if (next) nextTaskIds.push(next.id); }
    }
    return { ...await this.readWorkspace(), affectedIds: changes.map(change => change.next.id), changedCount: changes.length, nextTaskIds };
  }

  async importBackup(body: unknown) {
    const input = importSchema.parse(body);
    const backup = parseWorkspaceBackup(input.backup);
    const current = await this.readWorkspace();
    const plan = await buildImportPlan(backup, current, this.userId);
    if (input.phase === "preview") return plan.preview;
    if (plan.preview.token !== input.previewToken) throw new WorkspaceError(409, "Your workspace or backup changed after this preview. Review the backup again before importing.");
    // The owner lock covers planning, all inserts and COMMIT. No marker table or
    // conflict-ignore behavior is needed; any insert or deferred FK failure rolls
    // back projects and tasks together. Import never creates another occurrence.
    await this.insertProjects(plan.addedProjects);
    await this.insertTasks(plan.addedTasks);
    return { ...await this.readWorkspace(), summary: plan.preview.summary };
  }
}
