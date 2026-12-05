import type { Recurrence } from "./recurrence";
export type Subtask = { id: string; title: string; done: boolean };
export type Status = "todo" | "in_progress" | "done";
export type Priority = "low" | "medium" | "high";
export type Task = {
  id: string; title: string; description: string; status: Status; priority: Priority; project: string; projectId: string | null;
  dueDate: string | null; createdAt: string; updatedAt: string; completedAt: string | null;
  deletedAt: string | null; version: number; isSample: boolean;
  subtasks: Subtask[]; recurrence: Recurrence; repeatAnchorDay: number | null; generatedFrom: string | null;
  reminderAt: string | null; reminderDismissedAt: string | null;
};
export type TaskDraft = Pick<Task, "title" | "description" | "status" | "priority" | "project" | "projectId" | "dueDate" | "subtasks" | "recurrence" | "reminderAt">;
export const STATUSES: { id: Status; label: string }[] = [
  { id: "todo", label: "To do" }, { id: "in_progress", label: "In progress" }, { id: "done", label: "Done" },
];
export const PROJECTS = ["Website launch", "Personal", "Learning"];
export function localDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
export function offsetDate(date: string, offset: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return localDate(new Date(y, m - 1, d + offset, 12));
}
export function dateLabel(value: string, today: string): string {
  if (value === today) return "Today";
  if (value === offsetDate(today, 1)) return "Tomorrow";
  if (value === offsetDate(today, -1)) return "Yesterday";
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d, 12).toLocaleDateString(undefined, { month: "short", day: "numeric", ...(value.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" as const } : {}) });
}
export function sampleTasks(today: string): Task[] {
  const now = new Date().toISOString();
  const rows: (Omit<TaskDraft, "projectId" | "subtasks" | "recurrence" | "reminderAt"> & { days: number | null })[] = [
    { title: "Map out the first release", description: "Turn the big idea into a small, clear list of features we can ship.", status: "todo", priority: "high", project: "Website launch", dueDate: null, days: 0 },
    { title: "Read a chapter, take a note", description: "A little learning, every day. Save one idea worth coming back to.", status: "todo", priority: "low", project: "Learning", dueDate: null, days: 1 },
    { title: "Plan a weekend reset", description: "Make time for a walk, a good coffee, and a fresh start.", status: "todo", priority: "medium", project: "Personal", dueDate: null, days: 2 },
    { title: "Polish the mobile navigation", description: "Make every screen feel thoughtful, from desktop down to the smallest phone.", status: "in_progress", priority: "high", project: "Website launch", dueDate: null, days: 0 },
    { title: "Build a daily learning habit", description: "Set aside 20 minutes to try something new with TypeScript.", status: "in_progress", priority: "medium", project: "Learning", dueDate: null, days: -1 },
    { title: "Sketch the homepage layout", description: "Give the main ideas a little room to breathe.", status: "done", priority: "medium", project: "Website launch", dueDate: null, days: -1 },
    { title: "Organize the workspace", description: "Clear the desk. Clear the mind. Ready for what’s next.", status: "done", priority: "low", project: "Personal", dueDate: null, days: null },
  ];
  return rows.map(({ days, ...row }, i) => ({ ...row, id: `sample-${i}`, projectId: null, dueDate: days === null ? null : offsetDate(today, days), createdAt: now, updatedAt: now, completedAt: row.status === "done" ? now : null, deletedAt: null, version: 1, isSample: true,
    subtasks: i === 0 ? [{ id: "sample-check-1", title: "Choose the essential features", done: true }, { id: "sample-check-2", title: "Write the first release checklist", done: false }] : [],
    recurrence: i === 4 ? "daily" : "none", repeatAnchorDay: null, generatedFrom: null, reminderAt: null, reminderDismissedAt: null,
  }));
}
