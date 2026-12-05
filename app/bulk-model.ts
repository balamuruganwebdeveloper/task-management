import type { Priority, Status } from "./task-model";

export const MAX_BULK_TASKS = 50;

export type BulkAction =
  | { type: "status"; status: Status }
  | { type: "priority"; priority: Priority }
  | { type: "move"; projectId: string }
  | { type: "delete" }
  | { type: "restore" };

export type BulkTaskSelection = { id: string; version: number };
export type BulkTaskRequest = { items: BulkTaskSelection[]; action: BulkAction };
