"use client";

import { useId, useMemo, useState } from "react";
import { Check, CheckCheck, ChevronDown, FolderOpen, LoaderCircle, Repeat2, Trash2, X } from "lucide-react";
import { MAX_BULK_TASKS, type BulkAction } from "./bulk-model";
import type { Project } from "./project-model";
import "./bulk-actions.css";

export type BulkToolbarProps = {
  selectedCount: number;
  visibleCount: number;
  allVisibleSelected: boolean;
  busy: boolean;
  projects: Project[];
  mode: "tasks" | "trash";
  onSelectVisible: () => void;
  onClear: () => void;
  onAction: (action: BulkAction) => void;
};

const FIELD_ACTIONS = {
  complete: { type: "status", status: "done" },
  progress: { type: "status", status: "in_progress" },
  todo: { type: "status", status: "todo" },
  high: { type: "priority", priority: "high" },
  medium: { type: "priority", priority: "medium" },
  low: { type: "priority", priority: "low" },
} as const;
type ActionChoice = keyof typeof FIELD_ACTIONS | "move" | "";

export default function BulkToolbar({ selectedCount, visibleCount, allVisibleSelected, busy, projects, mode, onSelectVisible, onClear, onAction }: BulkToolbarProps) {
  const id = useId();
  const [choice, setChoice] = useState<ActionChoice>("");
  const [destination, setDestination] = useState("");
  const activeProjects = useMemo(() => projects.filter(project => !project.archivedAt), [projects]);
  const validDestination = activeProjects.some(project => project.id === destination);
  const validSelection = selectedCount > 0 && selectedCount <= MAX_BULK_TASKS;
  const canApply = validSelection && Boolean(choice) && (choice !== "move" || validDestination) && !busy;
  const selectionLabel = allVisibleSelected && visibleCount > 0
    ? visibleCount > MAX_BULK_TASKS ? `First ${MAX_BULK_TASKS} selected` : "All visible selected"
    : visibleCount > MAX_BULK_TASKS ? `Select first ${MAX_BULK_TASKS}` : "Select visible";

  function apply() {
    if (!canApply || !choice) return;
    if (choice === "move") onAction({ type: "move", projectId: destination });
    else onAction(FIELD_ACTIONS[choice]);
  }

  return <section className={`bulk-toolbar bulk-mode-${mode}`} aria-label={mode === "trash" ? "Restore selected tasks" : "Bulk task actions"} aria-busy={busy}>
    <fieldset className="bulk-toolbar-fields" disabled={busy}>
      <div className="bulk-selection-row">
        <div className="bulk-selection-summary"><span className="bulk-selection-mark" aria-hidden="true">{busy ? <LoaderCircle size={18} className="spin" /> : <CheckCheck size={18} />}</span><div><p className="bulk-selected-count" role="status" aria-live="polite" aria-atomic="true"><strong>{selectedCount}</strong> {selectedCount === 1 ? "task selected" : "tasks selected"}</p><p className="bulk-visible-count">{visibleCount} matching {visibleCount === 1 ? "task" : "tasks"} in this view</p></div></div>
        <div className="bulk-selection-buttons"><button type="button" className="bulk-select-visible" disabled={busy || visibleCount === 0 || allVisibleSelected} onClick={onSelectVisible}>{allVisibleSelected && visibleCount > 0 && <Check size={15} />}{selectionLabel}</button><button type="button" className="bulk-clear-selection" aria-label="Clear task selection" disabled={busy || selectedCount === 0} onClick={onClear}><X size={15} />Clear</button></div>
      </div>

      {mode === "tasks" ? <div className="bulk-task-actions">
        <label className="bulk-field" htmlFor={`${id}-action`}><span>Update selected tasks</span><span className="bulk-select-wrap"><select id={`${id}-action`} value={choice} disabled={busy || !validSelection} onChange={event => setChoice(event.target.value as ActionChoice)}><option value="">Choose an action</option><optgroup label="Status"><option value="complete">Mark complete</option><option value="progress">Set in progress</option><option value="todo">Set to do</option></optgroup><optgroup label="Priority"><option value="high">Set high priority</option><option value="medium">Set medium priority</option><option value="low">Set low priority</option></optgroup><option value="move">Move to a project</option></select><ChevronDown size={15} aria-hidden="true" /></span></label>
        {choice === "move" && <label className="bulk-field bulk-project-field" htmlFor={`${id}-project`}><span>Destination project</span><span className="bulk-select-wrap"><select id={`${id}-project`} value={validDestination ? destination : ""} disabled={busy || !validSelection || activeProjects.length === 0} onChange={event => setDestination(event.target.value)}><option value="">Choose a project</option>{activeProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select><ChevronDown size={15} aria-hidden="true" /></span></label>}
        <button type="button" className="bulk-apply-button" disabled={!canApply} onClick={apply}>{busy ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}Apply</button>
        <button type="button" className="bulk-trash-button" disabled={busy || !validSelection} onClick={() => { if (!busy && validSelection) onAction({ type: "delete" }); }}><Trash2 size={16} />Move to Trash</button>
      </div> : <div className="bulk-restore-actions"><span>Bring selected tasks back with their original details.</span><button type="button" className="bulk-restore-button" disabled={busy || !validSelection} onClick={() => { if (!busy && validSelection) onAction({ type: "restore" }); }}>{busy ? <LoaderCircle size={17} className="spin" /> : <FolderOpen size={17} />}Restore selected</button></div>}

      <div className="bulk-toolbar-notes"><p id={`${id}-limit`} className={selectedCount > MAX_BULK_TASKS ? "bulk-limit-error" : ""} role={selectedCount > MAX_BULK_TASKS ? "alert" : undefined}>{selectedCount > MAX_BULK_TASKS ? `Select ${MAX_BULK_TASKS} tasks or fewer before applying an action.` : `Select up to ${MAX_BULK_TASKS} tasks per action.${visibleCount > MAX_BULK_TASKS ? ` “Select first ${MAX_BULK_TASKS}” follows the current view order.` : ""}`}</p>{mode === "tasks" && choice === "complete" && validSelection && <p className="bulk-recurrence-note"><Repeat2 size={15} />Completing repeating tasks creates their next scheduled occurrence with a fresh checklist.</p>}{mode === "tasks" && choice === "move" && activeProjects.length === 0 && <p>Create or restore a project before moving tasks.</p>}</div>
    </fieldset>
  </section>;
}
