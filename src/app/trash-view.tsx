"use client";

import { useEffect, useId, useMemo, useState, type RefObject } from "react";
import { SquareCheckBig, Archive, CalendarDays, Check, Folder, FolderOpen, ListChecks, Repeat2, Search, ShieldCheck, Trash2, X } from "lucide-react";
import { dateLabel, localDate, type Task } from "./task-model";
import type { Project } from "./project-model";
import BulkToolbar from "./bulk-toolbar";
import { MAX_BULK_TASKS } from "./bulk-model";
import "./trash-view.css";

type TrashViewProps = {
  tasks: Task[];
  projects: Project[];
  today: string;
  busy: boolean;
  preview?: boolean;
  searchRef?: RefObject<HTMLInputElement | null>;
  onRestore: (task: Task) => void;
  onBulkRestore: (tasks: Task[]) => Promise<boolean>;
};

const STATUS_LABELS = { todo: "To do", in_progress: "In progress", done: "Done" };
const REPEAT_LABELS = { none: "", daily: "Repeats daily", weekly: "Repeats weekly", monthly: "Repeats monthly" };

function deletionLabel(value: string, today: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Deletion date unavailable";
  const calendarLabel = dateLabel(localDate(date), today || localDate());
  const day = calendarLabel === "Today" || calendarLabel === "Yesterday" ? calendarLabel.toLowerCase() : calendarLabel;
  return `Deleted ${day} at ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

export default function TrashView({ tasks, projects, today, busy, onRestore, onBulkRestore, preview = false, searchRef }: TrashViewProps) {
  const [query, setQuery] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const searchId = useId();
  const projectById = useMemo(() => new Map(projects.map(project => [project.id, project])), [projects]);
  const deleted = useMemo(() => tasks.filter(task => task.deletedAt).sort((a, b) => b.deletedAt!.localeCompare(a.deletedAt!) || b.createdAt.localeCompare(a.createdAt) || a.title.localeCompare(b.title)), [tasks]);
  const search = query.trim().toLocaleLowerCase();
  const matching = useMemo(() => deleted.filter(task => {
    if (!search) return true;
    const projectName = (task.projectId ? projectById.get(task.projectId)?.name : null) || task.project || "No project";
    return `${task.title} ${task.description} ${projectName} ${STATUS_LABELS[task.status]}`.toLocaleLowerCase().includes(search);
  }), [deleted, projectById, search]);
  const selected = matching.filter(task => selectedIds.has(task.id));
  const firstVisible = matching.slice(0, MAX_BULK_TASKS);
  const allVisibleSelected = firstVisible.length > 0 && firstVisible.every(task => selectedIds.has(task.id));
  useEffect(() => { setSelectedIds(new Set()); }, [query]);
  useEffect(() => {
    if (!selecting) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy && !document.querySelector("dialog[open]")) { setSelectedIds(new Set()); setSelecting(false); }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [selecting, busy]);
  function toggleSelected(task: Task) {
    if (busy) return;
    setSelectedIds(previous => {
      const next = new Set(matching.filter(t => previous.has(t.id)).map(t => t.id));
      if (next.has(task.id)) next.delete(task.id);
      else if (next.size < MAX_BULK_TASKS) next.add(task.id);
      return next;
    });
  }
  async function restoreSelected() {
    if (busy || !selected.length) return;
    if (await onBulkRestore(selected)) { setSelectedIds(new Set()); setSelecting(false); }
  }

  return <section className="trash-view" aria-label="Deleted tasks">
    <header className="trash-intro">
      <span className="trash-intro-icon"><Trash2 size={23} /></span>
      <div><h2>A little room to change your mind.</h2><p>{preview ? "Try restoring a task in this demo. Sign in to keep your Trash available after you close Daymark." : "Deleted tasks stay available here after you close Daymark. Restore a task to bring back its details and project association."}</p></div>
    </header>

    <div className="trash-toolbar">
      <div className="trash-search"><Search size={18} aria-hidden="true" /><label className="trash-sr-only" htmlFor={searchId}>Search deleted tasks</label><input ref={searchRef} id={searchId} type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search deleted tasks…" autoComplete="off" />{query && <button type="button" aria-label="Clear deleted task search" onClick={() => setQuery("")}><X size={16} /></button>}</div>
      <p className="trash-count" role="status" aria-atomic="true">{search && deleted.length > 0 ? `${matching.length} of ${deleted.length} tasks` : `${deleted.length} ${deleted.length === 1 ? "task" : "tasks"} available to restore`}</p>
      {deleted.length > 0 && <button type="button" className="bulk-select-button" aria-pressed={selecting} disabled={busy || (!selecting && !matching.length)} onClick={() => { setSelectedIds(new Set()); setSelecting(value => !value); }}>{selecting ? <X size={16} /> : <SquareCheckBig size={16} />}{selecting ? "Cancel selection" : "Select tasks"}</button>}
    </div>

    {selecting && <BulkToolbar selectedCount={selected.length} visibleCount={matching.length} allVisibleSelected={allVisibleSelected} busy={busy} projects={projects} mode="trash" onSelectVisible={() => setSelectedIds(new Set(firstVisible.map(task => task.id)))} onClear={() => setSelectedIds(new Set())} onAction={() => void restoreSelected()} />}

    {deleted.length === 0 ? <div className="trash-empty"><span className="trash-empty-icon"><ShieldCheck size={31} /></span><h3>Your Trash is clear.</h3><p>When you delete a task, you can find it here and restore it whenever you need it.</p></div>
      : matching.length === 0 ? <div className="trash-empty"><span className="trash-empty-icon"><Search size={29} /></span><h3>No matching tasks here.</h3><p>Try another task name or project, or clear your search to see everything in Trash.</p><button type="button" className="trash-clear-button" onClick={() => setQuery("")}>Clear search</button></div>
      : <ul className="trash-task-list" aria-label="Tasks available to restore">{matching.map(task => {
        const project = task.projectId ? projectById.get(task.projectId) : undefined;
        const projectName = project?.name || task.project || "No project";
        const archivedProject = Boolean(project?.archivedAt);
        const finishedSubtasks = task.subtasks.filter(subtask => subtask.done).length;
        return <li key={task.id}>
          <article className={`trash-task-card${selecting && selectedIds.has(task.id) ? " is-selected" : ""}`} aria-label={task.title}>
            <div className="trash-task-content"><h3>{selecting ? <label className="trash-selection-label"><input type="checkbox" className="task-select-checkbox" aria-label={`Select ${task.title}`} checked={selectedIds.has(task.id)} disabled={busy || (!selectedIds.has(task.id) && selected.length >= MAX_BULK_TASKS)} onChange={() => toggleSelected(task)} /><span>{task.title}</span></label> : task.title}</h3>{task.description && <p className="trash-task-description">{task.description}</p>}</div>
            {!selecting && <button type="button" className="trash-restore" disabled={busy} aria-label={`Restore ${task.title}`} onClick={() => onRestore(task)}><FolderOpen size={16} />Restore</button>}
            <div className="trash-task-meta">
              <span className="trash-project"><Folder size={14} /><span>{projectName}</span>{archivedProject && <span className="trash-archived-badge">Archived</span>}</span>
              <span className={`trash-status trash-status-${task.status}`}><span className="trash-status-marker">{task.status === "done" && <Check size={10} strokeWidth={3} />}</span>{STATUS_LABELS[task.status]}</span>
              {task.subtasks.length > 0 && <span><ListChecks size={15} />{finishedSubtasks}/{task.subtasks.length} subtasks</span>}
              {task.recurrence !== "none" && <span><Repeat2 size={15} />{REPEAT_LABELS[task.recurrence]}</span>}
              {task.dueDate && <span><CalendarDays size={14} />Due {dateLabel(task.dueDate, today || localDate())}</span>}
            </div>
            {archivedProject && <p className="trash-archived-note"><Archive size={15} /><span>Restoring keeps this task in its archived project.</span></p>}
            <p className="trash-deleted-date"><Trash2 size={13} /><time dateTime={task.deletedAt!}>{deletionLabel(task.deletedAt!, today)}</time></p>
          </article>
        </li>;
      })}</ul>}

    {deleted.length > 0 && <p className="trash-recovery-note"><ShieldCheck size={15} /><span>Restoring preserves the task’s status, checklist, repeat settings, and reminder.</span></p>}
  </section>;
}
