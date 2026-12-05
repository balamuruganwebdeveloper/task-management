import { localDate, offsetDate } from "./task-model";

export const PROJECT_COLORS = ["violet", "coral", "blue", "green", "amber"] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];
export type Project = {
  id: string; name: string; description: string; color: ProjectColor; targetDate: string | null;
  createdAt: string; updatedAt: string; archivedAt: string | null; version: number;
};
export type ProjectDraft = Pick<Project, "name" | "description" | "color" | "targetDate">;

/** Stable identifiers for the interactive preview; real project IDs are UUIDs. */
export function sampleProjects(today = localDate()): Project[] {
  const now = new Date().toISOString();
  return [
    { id: "preview-project-website-launch", name: "Website launch", description: "Bring the first release into focus, one clear step at a time.", color: "violet", targetDate: offsetDate(today, 14) },
    { id: "preview-project-personal", name: "Personal", description: "A little room for the everyday things that matter.", color: "coral", targetDate: null },
    { id: "preview-project-learning", name: "Learning", description: "Build useful skills through small, steady practice.", color: "blue", targetDate: offsetDate(today, 30) },
  ].map(project => ({ ...project, color: project.color as ProjectColor, createdAt: now, updatedAt: now, archivedAt: null, version: 1 }));
}
