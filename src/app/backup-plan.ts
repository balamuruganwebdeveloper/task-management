import { parseWorkspaceBackup, type ImportPreview, type WorkspaceBackup } from "./backup-model";
import type { Project } from "./project-model";
import type { Task } from "./task-model";

export type { ImportPreview, ImportSummary } from "./backup-model";
export type ImportWorkspace = { projects: Project[]; tasks: Task[]; trash: Task[] };
export type ImportPlan = { preview: ImportPreview; addedProjects: Project[]; addedTasks: Task[] };

function nameKey(name: string): string { return name.trim().normalize("NFKC").toLowerCase(); }

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${stableJson(object[key])}`).join(",")}}`;
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

async function remappedId(namespace: string, kind: "project" | "task", sourceId: string): Promise<string> {
  const bytes = (await digest(JSON.stringify(["Daymark workspace import v1", namespace, kind, sourceId]))).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function conflictFreeName(original: string, reserved: Set<string>): string {
  if (!reserved.has(nameKey(original))) return original;
  for (let number = 1; ; number += 1) {
    const suffix = number === 1 ? " (imported)" : ` (imported ${number})`;
    let base = original.trim().slice(0, 48 - suffix.length).trimEnd();
    // Do not split a UTF-16 surrogate pair when a long name contains emoji.
    if (/[\uD800-\uDBFF]$/.test(base)) base = base.slice(0, -1);
    const candidate = `${base || "Project"}${suffix}`;
    if (!reserved.has(nameKey(candidate))) return candidate;
  }
}

/** A deterministic, side-effect-free preview shared by the private app and demo. */
export async function buildImportPlan(source: WorkspaceBackup, current: ImportWorkspace, namespace: string): Promise<ImportPlan> {
  const backup = parseWorkspaceBackup(source);
  const incomingTasks = [...backup.tasks, ...backup.trash];
  const currentTasks = [...current.tasks, ...current.trash];
  const [projectIds, taskIds] = await Promise.all([
    Promise.all(backup.projects.map(async project => [project.id, await remappedId(namespace, "project", project.id)] as const)),
    Promise.all(incomingTasks.map(async task => [task.id, await remappedId(namespace, "task", task.id)] as const)),
  ]);
  const newProjectId = new Map(projectIds);
  const newTaskId = new Map(taskIds);
  const currentProjectById = new Map(current.projects.map(project => [project.id, project]));
  const currentTaskById = new Map(currentTasks.map(task => [task.id, task]));
  const reservedNames = new Set(current.projects.map(project => nameKey(project.name)));
  const resolvedProjects = new Map<string, Project>();
  const addedProjects: Project[] = [];
  const addedProjectSources = new Set<string>();
  let renamedProjects = 0;

  // Stable ordering makes suffix allocation deterministic even when file arrays
  // were reordered. A previously remapped record wins over a direct-ID alias.
  for (const project of [...backup.projects].sort((a, b) => a.id.localeCompare(b.id))) {
    const id = newProjectId.get(project.id)!;
    const existing = currentProjectById.get(id) ?? currentProjectById.get(project.id);
    if (existing) { resolvedProjects.set(project.id, existing); continue; }
    const name = conflictFreeName(project.name, reservedNames);
    if (name !== project.name) renamedProjects += 1;
    const added = { ...project, id, name, version: 1 };
    reservedNames.add(nameKey(name));
    addedProjects.push(added);
    addedProjectSources.add(project.id);
    resolvedProjects.set(project.id, added);
  }

  const incomingById = new Map(incomingTasks.map(task => [task.id, task]));
  const ordered: Task[] = [];
  const visited = new Set<string>();
  function visit(task: Task) {
    if (visited.has(task.id)) return;
    if (task.generatedFrom) visit(incomingById.get(task.generatedFrom)!);
    visited.add(task.id);
    ordered.push(task);
  }
  for (const task of [...incomingTasks].sort((a, b) => a.id.localeCompare(b.id))) visit(task);

  const resolvedTasks = new Map<string, Task>();
  const childByParent = new Map(currentTasks.filter(task => task.generatedFrom !== null).map(task => [task.generatedFrom!, task]));
  const addedTasks: Task[] = [];
  let reusedOccurrences = 0;
  for (const task of ordered) {
    const id = newTaskId.get(task.id)!;
    const parentId = task.generatedFrom ? resolvedTasks.get(task.generatedFrom)!.id : null;
    const existing = currentTaskById.get(id) ?? currentTaskById.get(task.id);
    if (existing) { resolvedTasks.set(task.id, existing); continue; }
    const representedOccurrence = parentId ? childByParent.get(parentId) : undefined;
    if (representedOccurrence) {
      resolvedTasks.set(task.id, representedOccurrence);
      reusedOccurrences += 1;
      continue;
    }
    const project = resolvedProjects.get(task.projectId!)!;
    const added: Task = { ...task, id, projectId: project.id, project: project.name, generatedFrom: parentId, version: 1, isSample: false };
    resolvedTasks.set(task.id, added);
    if (parentId) childByParent.set(parentId, added);
    addedTasks.push(added);
  }

  const resultingProjects = new Map([...current.projects, ...addedProjects].map(project => [project.id, project]));
  const summary = {
    projectsToAdd: addedProjects.length,
    projectsSkipped: backup.projects.length - addedProjects.length,
    tasksToAdd: addedTasks.filter(task => task.deletedAt === null).length,
    trashToAdd: addedTasks.filter(task => task.deletedAt !== null).length,
    tasksSkipped: incomingTasks.length - addedTasks.length,
    archivedTasksToAdd: addedTasks.filter(task => task.deletedAt === null && resultingProjects.get(task.projectId!)?.archivedAt !== null).length,
  };
  const warnings: string[] = [];
  if (summary.projectsSkipped || summary.tasksSkipped) warnings.push("Existing projects and tasks will keep their current details and state, including tasks already in Trash.");
  if (renamedProjects) warnings.push(`${renamedProjects} ${renamedProjects === 1 ? "project has" : "projects have"} a name already in use and will receive a unique “(imported)” suffix.`);
  if (reusedOccurrences) warnings.push(`${reusedOccurrences} recurring ${reusedOccurrences === 1 ? "occurrence is" : "occurrences are"} already represented. The existing occurrence will be kept and later links will point to it.`);
  if (summary.archivedTasksToAdd) warnings.push(`${summary.archivedTasksToAdd} imported ${summary.archivedTasksToAdd === 1 ? "task will" : "tasks will"} remain in archived projects.`);
  const snapshot = {
    projects: [...current.projects].sort((a, b) => a.id.localeCompare(b.id)),
    tasks: [...current.tasks].sort((a, b) => a.id.localeCompare(b.id)),
    trash: [...current.trash].sort((a, b) => a.id.localeCompare(b.id)),
  };
  const tokenBytes = await digest(stableJson({ purpose: "Daymark import preview v1", namespace, backup, current: snapshot }));
  const token = [...tokenBytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return {
    preview: {
      token, summary, warnings,
      projects: backup.projects.map(project => {
        const resolved = resolvedProjects.get(project.id)!;
        return { name: resolved.name, action: addedProjectSources.has(project.id) ? "add" : "keep", archived: resolved.archivedAt !== null };
      }),
    },
    addedProjects, addedTasks,
  };
}
