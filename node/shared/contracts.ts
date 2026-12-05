import type { Project } from "../../app/project-model";
import type { Task } from "../../app/task-model";

export type { Project, Task };
export type Layout = "board" | "list" | "calendar";
export type TaskSort = "newest" | "due" | "priority";
export type PublicUser = { id: string; name: string; email: string };
export type UserPreferences = { layout: Layout; sort: TaskSort; browserAlerts: boolean; notifiedKeys: string[] };
export type Preferences = UserPreferences;
export type SessionResponse =
  | { authenticated: false }
  | { authenticated: true; user: PublicUser; csrfToken: string; preferences: UserPreferences };
export type WorkspaceResponse = { tasks: Task[]; trash: Task[]; projects: Project[]; canAddSamples: boolean };
export type ApiErrorResponse = { error: string };

export function defaultPreferences(): UserPreferences {
  return { layout: "board", sort: "newest", browserAlerts: false, notifiedKeys: [] };
}
