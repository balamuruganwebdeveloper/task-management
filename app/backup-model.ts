import { z } from "zod";
import { PROJECT_COLORS, type Project } from "./project-model";
import type { Task } from "./task-model";

export const MAX_BACKUP_BYTES = 2 * 1024 * 1024;
export const MAX_BACKUP_TASKS = 500;
export const MAX_BACKUP_PROJECTS = 100;

export type WorkspaceBackup = {
  app: "Daymark";
  schemaVersion: 2;
  exportedAt: string;
  projects: Project[];
  tasks: Task[];
  trash: Task[];
};

export type ImportSummary = {
  projectsToAdd: number;
  projectsSkipped: number;
  tasksToAdd: number;
  trashToAdd: number;
  tasksSkipped: number;
  /** Active imported tasks whose resolved project is archived; excludes trash. */
  archivedTasksToAdd: number;
};

export type ImportPreview = {
  token: string;
  summary: ImportSummary;
  projects: { name: string; action: "add" | "keep"; archived: boolean }[];
  warnings: string[];
};

export class BackupValidationError extends Error {
  constructor(message: string, public readonly status: 400 | 413 = 400) { super(message); this.name = "BackupValidationError"; }
}

const id = z.string().min(1, "An identifier is missing.").max(512, "An identifier is too long.").refine(value => value.trim().length > 0, "An identifier cannot be blank.");
const version = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const timestamp = z.string().max(64).datetime({ offset: true }).refine(value => Number(value.slice(0, 4)) >= 1 && Number.isFinite(Date.parse(value)), "Use a valid ISO timestamp with a timezone.");
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD for calendar dates.").refine(value => {
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1900 || year > 9999) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}, "Choose a real calendar date between years 1900 and 9999.");
const nonblank = (limit: number, label: string) => z.string().max(limit, `${label} is too long.`).refine(value => value.trim().length > 0, `${label} cannot be blank.`);

const projectSchema = z.object({
  id, name: nonblank(48, "Project name"), description: z.string().max(1000), color: z.enum(PROJECT_COLORS),
  targetDate: calendarDate.nullable(), createdAt: timestamp, updatedAt: timestamp, archivedAt: timestamp.nullable(), version,
}).strict();
const subtaskSchema = z.object({ id: nonblank(80, "Subtask identifier"), title: nonblank(200, "Subtask title"), done: z.boolean() }).strict();
const taskSchema = z.object({
  id, title: nonblank(160, "Task title"), description: z.string().max(4000),
  status: z.enum(["todo", "in_progress", "done"]), priority: z.enum(["low", "medium", "high"]),
  project: nonblank(48, "Task project name"), projectId: id,
  dueDate: calendarDate.nullable(), createdAt: timestamp, updatedAt: timestamp, completedAt: timestamp.nullable(), deletedAt: timestamp.nullable(),
  version, isSample: z.boolean(), subtasks: z.array(subtaskSchema).max(40),
  recurrence: z.enum(["none", "daily", "weekly", "monthly"]), repeatAnchorDay: z.number().int().min(1).max(31).nullable(),
  generatedFrom: id.nullable(), reminderAt: timestamp.nullable(), reminderDismissedAt: timestamp.nullable(),
}).strict();
const backupSchema = z.object({
  app: z.literal("Daymark"), schemaVersion: z.literal(2), exportedAt: timestamp,
  projects: z.array(projectSchema).max(MAX_BACKUP_PROJECTS, `A backup can contain at most ${MAX_BACKUP_PROJECTS} projects.`),
  tasks: z.array(taskSchema).max(MAX_BACKUP_TASKS), trash: z.array(taskSchema).max(MAX_BACKUP_TASKS),
}).strict();

/** Validate an exported v2 workspace without silently dropping fields or changing data. */
export function parseWorkspaceBackup(value: unknown): WorkspaceBackup {
  let serialized: string | undefined;
  try { serialized = JSON.stringify(value); } catch { throw new BackupValidationError("The backup must contain valid JSON data."); }
  if (serialized && new TextEncoder().encode(serialized).byteLength > MAX_BACKUP_BYTES) {
    throw new BackupValidationError("This backup is larger than 2 MB. Choose a smaller backup.", 413);
  }
  const result = backupSchema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const location = issue.path.length ? ` at ${issue.path.map(part => typeof part === "number" ? `[${part + 1}]` : part).join(".")}` : "";
    throw new BackupValidationError(`Invalid Daymark backup${location}: ${issue.message}`);
  }
  const backup = result.data;
  const allTasks = [...backup.tasks, ...backup.trash];
  if (allTasks.length > MAX_BACKUP_TASKS) throw new BackupValidationError(`A backup can contain at most ${MAX_BACKUP_TASKS} tasks, including Trash.`);
  const projectIds = new Set(backup.projects.map(project => project.id));
  if (projectIds.size !== backup.projects.length) throw new BackupValidationError("Two projects have the same identifier. Each project must have its own identifier.");
  const taskById = new Map(allTasks.map(task => [task.id, task]));
  if (taskById.size !== allTasks.length) throw new BackupValidationError("Two tasks have the same identifier, including tasks in Trash.");
  const parentsWithChildren = new Set<string>();
  for (const task of allTasks) {
    if (!projectIds.has(task.projectId)) throw new BackupValidationError(`The task “${task.title}” references a project missing from this backup.`);
    if (new Set(task.subtasks.map(subtask => subtask.id)).size !== task.subtasks.length) throw new BackupValidationError(`The task “${task.title}” has duplicate subtask identifiers.`);
    if (task.recurrence !== "none" && !task.dueDate) throw new BackupValidationError(`The repeating task “${task.title}” needs a due date.`);
    if (task.generatedFrom !== null) {
      if (!taskById.has(task.generatedFrom)) throw new BackupValidationError(`The task “${task.title}” references a recurring parent missing from this backup.`);
      if (parentsWithChildren.has(task.generatedFrom)) throw new BackupValidationError("Two recurring occurrences refer to the same parent task. Only one next occurrence is allowed.");
      parentsWithChildren.add(task.generatedFrom);
    }
  }
  if (backup.tasks.some(task => task.deletedAt !== null)) throw new BackupValidationError("Deleted tasks must be in the backup’s Trash list.");
  if (backup.trash.some(task => task.deletedAt === null)) throw new BackupValidationError("Every task in the Trash list needs its original deletion timestamp.");

  const checked = new Set<string>();
  for (const task of allTasks) {
    const path = new Set<string>();
    let current: typeof task | undefined = task;
    while (current && !checked.has(current.id)) {
      if (path.has(current.id)) throw new BackupValidationError("Recurring task links contain a cycle. Each occurrence must lead back to an earlier parent without looping.");
      path.add(current.id);
      current = current.generatedFrom ? taskById.get(current.generatedFrom) : undefined;
    }
    for (const entry of path) checked.add(entry);
  }
  return backup;
}
