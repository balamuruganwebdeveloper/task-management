import { z } from "zod";
import { MAX_BULK_TASKS } from "../../app/bulk-model";
import { PROJECT_COLORS } from "../../app/project-model";

export class WorkspaceError extends Error {
  constructor(public readonly status: number, message: string) { super(message); this.name = "WorkspaceError"; }
}

// Preserve the existing UUID-shaped identifier contract across the Zod upgrade.
export const uuidSchema = z.guid("Choose a valid record identifier.").transform(value => value.toLowerCase());
export const versionSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD for the date.").refine(value => {
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1900 || year > 9999) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}, "Choose a valid calendar date.");

const projectFieldSchemas = {
  name: z.string().trim().min(1, "Give your project a name.").max(48, "Keep the project name to 48 characters or fewer."),
  description: z.string().max(1000),
  color: z.enum(PROJECT_COLORS),
  targetDate: dateSchema.nullable(),
};
export const projectFields = z.object({
  ...projectFieldSchemas,
  description: projectFieldSchemas.description.default(""),
  color: projectFieldSchemas.color.default("violet"),
  targetDate: projectFieldSchemas.targetDate.default(null),
});
export const createProjectSchema = projectFields.extend({ id: uuidSchema }).strict();
// PATCH fields intentionally have no creation defaults: absent keys stay absent.
export const patchProjectSchema = z.object(projectFieldSchemas).partial().extend({ version: versionSchema, archived: z.boolean().optional() }).strict();

const taskFieldSchemas = {
  title: z.string().trim().min(1, "Give your task a title.").max(160),
  description: z.string().max(4000),
  status: z.enum(["todo", "in_progress", "done"]),
  priority: z.enum(["low", "medium", "high"]),
  project: z.string().trim().min(1, "Choose or name a project.").max(48),
  projectId: uuidSchema.nullable(),
  dueDate: dateSchema.nullable(),
  subtasks: z.array(z.object({ id: z.string().min(1).max(80), title: z.string().trim().min(1).max(200), done: z.boolean() }).strict()).max(40),
  recurrence: z.enum(["none", "daily", "weekly", "monthly"]),
  reminderAt: z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString()).nullable(),
};
export const taskFields = z.object({
  ...taskFieldSchemas,
  description: taskFieldSchemas.description.default(""),
  status: taskFieldSchemas.status.default("todo"),
  priority: taskFieldSchemas.priority.default("medium"),
  project: taskFieldSchemas.project.default("Personal"),
  projectId: taskFieldSchemas.projectId.default(null),
  dueDate: taskFieldSchemas.dueDate.default(null),
  subtasks: taskFieldSchemas.subtasks.default([]),
  recurrence: taskFieldSchemas.recurrence.default("none"),
  reminderAt: taskFieldSchemas.reminderAt.default(null),
});
export const createTaskSchema = taskFields.extend({ id: uuidSchema }).strict();
export const patchTaskSchema = z.object(taskFieldSchemas).partial().extend({ version: versionSchema, restore: z.boolean().optional(), dismissReminder: z.boolean().optional() }).strict();
export const deleteTaskSchema = z.object({ version: versionSchema }).strict();
export const sampleSchema = z.object({ today: dateSchema }).strict();

export function validateSchedule<T extends z.infer<typeof taskFields>>(input: T): T {
  if (input.recurrence !== "none" && !input.dueDate) throw new WorkspaceError(400, "Choose a due date for a repeating task.");
  if (new Set(input.subtasks.map(subtask => subtask.id)).size !== input.subtasks.length) throw new WorkspaceError(400, "Each subtask needs its own identifier.");
  return input;
}

const bulkActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status"), status: z.enum(["todo", "in_progress", "done"]) }).strict(),
  z.object({ type: z.literal("priority"), priority: z.enum(["low", "medium", "high"]) }).strict(),
  z.object({ type: z.literal("move"), projectId: uuidSchema }).strict(),
  z.object({ type: z.literal("delete") }).strict(),
  z.object({ type: z.literal("restore") }).strict(),
]);
export const bulkSchema = z.object({
  items: z.array(z.object({ id: uuidSchema, version: versionSchema }).strict())
    .min(1, "Select at least one task.").max(MAX_BULK_TASKS, `Select no more than ${MAX_BULK_TASKS} tasks.`)
    .refine(items => new Set(items.map(item => item.id)).size === items.length, "Select each task only once."),
  action: bulkActionSchema,
}).strict();

export const importSchema = z.object({
  phase: z.enum(["preview", "apply"]), backup: z.unknown(),
  previewToken: z.string().regex(/^[a-f0-9]{64}$/, "Review the backup again to obtain a valid preview token.").optional(),
}).strict().refine(value => value.phase !== "apply" || !!value.previewToken, "Review the backup before importing it.");

export function projectNameKey(name: string): string { return name.trim().normalize("NFKC").toLowerCase(); }
