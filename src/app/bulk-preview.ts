import type { Project } from "./project-model";
import type { Task } from "./task-model";
import { MAX_BULK_TASKS, type BulkAction } from "./bulk-model";
import { nextOccurrenceDate, shiftedReminder } from "./recurrence";

/** The anonymous demo applies a whole selection together, like the saved workspace. */
export function applyPreviewBulk(tasks: Task[], projects: Project[], selected: Task[], action: BulkAction) {
  if (!selected.length || selected.length > MAX_BULK_TASKS || new Set(selected.map(t => t.id)).size !== selected.length) throw new Error(`Choose between 1 and ${MAX_BULK_TASKS} tasks.`);
  const records = new Map(tasks.map(t => [t.id, t]));
  const projectMap = new Map(projects.map(p => [p.id, p]));
  const destination = action.type === "move" ? projectMap.get(action.projectId) : null;
  if (action.type === "move" && (!destination || destination.archivedAt)) throw new Error("Choose an active project to move these tasks into.");
  for (const item of selected) {
    const current = records.get(item.id);
    if (!current || current.version !== item.version) throw new Error("Your selection changed. Choose your tasks again.");
    if (Boolean(current.deletedAt) !== (action.type === "restore")) throw new Error("Your selection includes tasks that are no longer available in this view.");
    if (action.type !== "delete" && action.type !== "restore" && projectMap.get(current.projectId || "")?.archivedAt) throw new Error("Restore the archived project before editing its tasks.");
  }
  const stamp = new Date().toISOString();
  const affectedIds: string[] = [];
  const nextTaskIds: string[] = [];
  const changedParents: Task[] = [];
  for (const item of selected) {
    const current = records.get(item.id)!;
    if ((action.type === "status" && current.status === action.status) || (action.type === "priority" && current.priority === action.priority) || (action.type === "move" && current.projectId === action.projectId)) continue;
    const next = { ...current, version: current.version + 1, updatedAt: stamp };
    if (action.type === "status") {
      next.status = action.status;
      next.completedAt = action.status === "done" ? current.completedAt || stamp : null;
      if (action.status === "done") { next.subtasks = current.subtasks.map(s => ({ ...s, done: true })); changedParents.push(next); }
    } else if (action.type === "priority") next.priority = action.priority;
    else if (action.type === "move") { next.projectId = destination!.id; next.project = destination!.name; }
    else next.deletedAt = action.type === "delete" ? stamp : null;
    records.set(next.id, next);
    affectedIds.push(next.id);
  }
  const generated = new Set(tasks.map(t => t.generatedFrom).filter(Boolean));
  for (const parent of changedParents) {
    if (!parent.dueDate || parent.recurrence === "none" || generated.has(parent.id)) continue;
    const dueDate = nextOccurrenceDate(parent.dueDate, parent.recurrence, parent.repeatAnchorDay);
    if (!dueDate) continue;
    const next: Task = { ...parent, id: crypto.randomUUID(), status: "todo", dueDate, subtasks: parent.subtasks.map(s => ({ ...s, done: false })),
      version: 1, generatedFrom: parent.id, completedAt: null, deletedAt: null, createdAt: stamp,
      reminderAt: shiftedReminder(parent.reminderAt, parent.dueDate, dueDate), reminderDismissedAt: null,
    };
    records.set(next.id, next); generated.add(parent.id); nextTaskIds.push(next.id);
  }
  const all = [...records.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { tasks: all.filter(t => !t.deletedAt), trash: all.filter(t => !!t.deletedAt), projects, canAddSamples: false, affectedIds, changedCount: affectedIds.length, nextTaskIds };
}
