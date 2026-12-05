"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { SquareCheckBig, Archive, ArchiveRestore, Pencil, Bell, BellRing, Repeat2, ListChecks, ArrowDownWideNarrow, CalendarDays, CalendarClock, Check, CheckCheck, CheckCircle2, ChevronDown, ChevronRight, CircleHelp, Clock3, Download, Upload, Flag, Folder, LayoutGrid, List, LoaderCircle, Menu, Plus, Search, ShieldCheck, Sparkles, Sun, Trash2, X, SlidersHorizontal, Leaf, RefreshCw } from "lucide-react";
import CalendarView from "./calendar-view";
import TaskExtras from "./task-extras";
import ReminderCenter from "./reminder-center";
import { ProjectForm, ProjectsView } from "./project-views";
import TrashView from "./trash-view";
import { sampleProjects, type Project, type ProjectDraft } from "./project-model";
import BulkToolbar from "./bulk-toolbar";
import { MAX_BULK_TASKS, type BulkAction } from "./bulk-model";
import { applyPreviewBulk } from "./bulk-preview";
import BackupImport from "./backup-import";
import type { ImportPreview, WorkspaceBackup } from "./backup-model";
import { buildImportPlan } from "./backup-plan";
import { nextOccurrenceDate, shiftedReminder } from "./recurrence";
import "./task-features.css";
import "./workspace-features.css";
import { dateLabel, localDate, offsetDate, sampleTasks, STATUSES, type Priority, type Status, type Task, type TaskDraft } from "./task-model";

type View = "all" | "today" | "upcoming" | "completed" | "projects" | "trash";
type Toast = { message: string; error?: boolean; undo?: Task; undoMany?: Task[]; refresh?: boolean };
type WorkspaceData = { tasks: Task[]; trash: Task[]; projects: Project[]; canAddSamples: boolean };
type BulkResult = WorkspaceData & { affectedIds: string[]; changedCount: number; nextTaskIds: string[] };
const VIEW_NAMES: Record<View, string> = { all: "My tasks", today: "Today", upcoming: "Upcoming", completed: "Completed", projects: "Projects", trash: "Trash" };
const priorityWeight: Record<Priority, number> = { high: 0, medium: 1, low: 2 };

export class ApiRequestError extends Error {
  constructor(message: string, public status: number) { super(message); this.name = "ApiRequestError"; }
}

export type TaskApiClient = <T>(path: string, method?: string, body?: unknown) => Promise<T>;
export type TaskPreferences = { layout: "board" | "list" | "calendar"; sort: "newest" | "due" | "priority"; browserAlerts: boolean; notifiedKeys: string[] };

async function defaultApi<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), cache: "no-store" });
  const data = await response.json().catch(() => ({ error: "We couldn’t reach your workspace. Please try again." }));
  if (!response.ok) throw new ApiRequestError(data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : "Something went wrong. Please try again.", response.status);
  return data as T;
}

function Modal({ children, onClose, title, wide = false, locked = false }: { children: ReactNode; onClose: () => void; title: string; wide?: boolean; locked?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    dialog?.showModal();
    dialog?.querySelector<HTMLInputElement>("input:not([type=hidden])")?.focus();
    const scroll = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { dialog?.close(); document.body.style.overflow = scroll; previous?.focus(); };
  }, []);
  return <dialog ref={ref} className={`dialog ${wide ? "dialog-wide" : ""}`} aria-labelledby="dialog-title" onCancel={e => { e.preventDefault(); if (!lockedRef.current) onClose(); }} onClick={e => { if (e.target === e.currentTarget && !locked) onClose(); }}>
    <div className="dialog-inner"><header className="dialog-header"><div><span className="eyebrow">A LITTLE CLARITY GOES A LONG WAY</span><h2 id="dialog-title">{title}</h2></div><button type="button" className="icon-button" aria-label="Close dialog" disabled={locked} onClick={onClose}><X size={20} /></button></header>{children}</div>
  </dialog>;
}

function TaskForm({ task, initialStatus, initialDueDate, project, today, projects, saving, error, onSave, onDelete, onClose }: { task: Task | null; initialStatus: Status; initialDueDate: string | null; project: string | null; today: string; projects: Project[]; saving: boolean; error: string; onSave: (draft: TaskDraft) => void; onDelete: (task: Task) => void; onClose: () => void }) {
  const initialProject = projects.find(p => p.id === project) || projects.find(p => p.name.toLowerCase() === "personal") || projects[0];
  const [draft, setDraft] = useState<TaskDraft>(task ? { title: task.title, description: task.description, status: task.status, priority: task.priority, project: task.project, projectId: task.projectId, dueDate: task.dueDate, subtasks: task.subtasks, recurrence: task.recurrence, reminderAt: task.reminderAt } : { title: "", description: "", status: initialStatus, priority: "medium", project: initialProject?.name || "Personal", projectId: initialProject?.id || null, dueDate: initialDueDate, subtasks: [], recurrence: "none", reminderAt: null });
  const [validation, setValidation] = useState("");
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!draft.title.trim()) { setValidation("Give your task a title before saving."); return; }
    if (!draft.project.trim()) { setValidation("Choose or name a project."); return; }
    const values = new FormData(e.currentTarget as HTMLFormElement);
    const dueDate = String(values.get("dueDate") || "") || null;
    const reminderLocal = String(values.get("reminderLocal") || "");
    const reminder = reminderLocal ? new Date(reminderLocal) : null;
    if (reminder && !Number.isFinite(reminder.getTime())) { setValidation("Choose a valid reminder date and time."); return; }
    if (draft.recurrence !== "none" && !dueDate) { setValidation("Choose a due date for a repeating task."); return; }
    setValidation("");
    onSave({ ...draft, title: draft.title.trim(), project: draft.project.trim(), dueDate, reminderAt: reminder ? reminder.toISOString() : null });
  }
  return <form onSubmit={submit} className="task-form"><fieldset disabled={saving} className="task-fields">
    <label className="field">Task name <span className="required">*</span><input autoFocus required maxLength={160} value={draft.title} placeholder="What would you like to get done?" onChange={e => setDraft({ ...draft, title: e.target.value })} /></label>
    <label className="field">Description <span className="optional">Optional</span><textarea rows={3} maxLength={4000} value={draft.description} placeholder="A few details, an idea, or a next step…" onChange={e => setDraft({ ...draft, description: e.target.value })} /></label>
    <div className="form-grid"><label className="field">Status<div className="select-wrap"><select value={draft.status} onChange={e => setDraft({ ...draft, status: e.target.value as Status, subtasks: e.target.value === "done" ? draft.subtasks.map(s => ({ ...s, done: true })) : draft.subtasks })}>{STATUSES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select><ChevronDown size={16} /></div></label><label className="field">Priority<div className="select-wrap"><select value={draft.priority} onChange={e => setDraft({ ...draft, priority: e.target.value as Priority })}><option value="low">Low priority</option><option value="medium">Medium priority</option><option value="high">High priority</option></select><ChevronDown size={16} /></div></label></div>
    <div className="form-grid"><label className="field">Project<div className="select-wrap"><select value={draft.projectId || "new"} onChange={e => { const selected = projects.find(p => p.id === e.target.value); setDraft({ ...draft, projectId: selected?.id || null, project: selected?.name || "" }); }}>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}<option value="new">New project…</option></select><ChevronDown size={16} /></div></label><label className="field">Due date <span className="optional">Optional</span><input type="date" name="dueDate" min="1900-01-01" max="9999-12-31" value={draft.dueDate || ""} onChange={e => setDraft({ ...draft, dueDate: e.target.value || null })} /></label></div>
    {!draft.projectId && <label className="field">New project name<input maxLength={48} required value={draft.project} placeholder="Give this work a home" onChange={e => setDraft({ ...draft, project: e.target.value })} /></label>}
    <div className="form-hints"><span>Manage project details in Projects.</span><button className="text-button" type="button" onClick={() => setDraft({ ...draft, dueDate: today })}>Set due today</button></div>
    <TaskExtras draft={draft} onChange={setDraft} today={today} />
    </fieldset>{(error || validation) && <p role="alert" className="form-error">{error || validation}</p>}
    <footer className="dialog-footer">{task ? <button type="button" className="danger-button" disabled={saving} onClick={() => onDelete(task)}><Trash2 size={17} /> Delete task</button> : <span className="form-note"><ShieldCheck size={15} /> Your own space</span>}<div><button type="button" className="button secondary" disabled={saving} onClick={onClose}>Cancel</button><button className="button primary" type="submit" disabled={saving}>{saving ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}{saving ? "Saving…" : task ? "Save changes" : "Create task"}</button></div></footer>
  </form>;
}

function TaskCard({ task, today, projectColor, busy, onEdit, onStatus, list, selecting = false, selected = false, selectionFull = false, onSelect }: { task: Task; today: string; projectColor: string; busy: boolean; onEdit: () => void; onStatus: (status: Status) => void; list?: boolean; selecting?: boolean; selected?: boolean; selectionFull?: boolean; onSelect?: () => void }) {
  const overdue = Boolean(task.dueDate && task.dueDate < today && task.status !== "done");
  return <article className={`task-card ${task.status === "done" ? "is-done" : ""} ${list ? "list-card" : ""} ${selected && selecting ? "is-selected" : ""}`} draggable={!busy && !list && !selecting} onDragStart={e => { e.dataTransfer.setData("text/task-id", task.id); e.dataTransfer.effectAllowed = "move"; }}>
    <div className="card-top"><span className={`project-tag ${projectColor}`}><span className="project-mark" />{task.project}</span><span className={`priority priority-${task.priority}`}><Flag size={12} />{task.priority}</span></div>
    <div className="card-title-row">{selecting ? <input type="checkbox" className="task-select-checkbox" aria-label={`Select ${task.title}`} checked={selected} disabled={busy || (!selected && selectionFull)} onChange={onSelect} /> : <button className={`complete-button ${task.status === "done" ? "checked" : ""}`} onClick={() => onStatus(task.status === "done" ? "todo" : "done")} disabled={busy} aria-label={`${task.status === "done" ? "Reopen" : "Complete"} ${task.title}`}>{task.status === "done" && <Check size={13} strokeWidth={3} />}</button>}<button className="task-title" disabled={busy || (selecting && !selected && selectionFull)} onClick={selecting ? onSelect : onEdit}>{task.title}</button></div>
    {task.description && <p className="task-description">{task.description}</p>}
    {(task.subtasks.length > 0 || task.recurrence !== "none" || task.reminderAt) && <div className="task-features-row">{task.subtasks.length > 0 && <span><ListChecks size={14} />{task.subtasks.filter(s => s.done).length}/{task.subtasks.length}<span className="subtask-progress"><span style={{width: `${task.subtasks.filter(s => s.done).length / task.subtasks.length * 100}%`}} /></span></span>}{task.recurrence !== "none" && <span><Repeat2 size={14} />{task.recurrence}</span>}{task.reminderAt && !task.reminderDismissedAt && task.status !== "done" && <span title={new Date(task.reminderAt).toLocaleString()}><Bell size={13} />Reminder</span>}</div>}
    <div className="card-footer"><span className={`due-date ${overdue ? "overdue" : task.dueDate === today && task.status !== "done" ? "due-today" : ""}`}><CalendarDays size={14} />{task.dueDate ? `${overdue ? "Overdue · " : ""}${dateLabel(task.dueDate, today)}` : "No due date"}</span><div className="status-select"><select aria-label={`Status for ${task.title}`} value={task.status} disabled={busy || selecting} onChange={e => onStatus(e.target.value as Status)}>{STATUSES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select><ChevronDown size={13} /></div></div>
  </article>;
}

export default function TaskApp({ displayName, preview, apiClient, accountActions, preferences, onPreferencesChange }: { displayName: string; preview: boolean; apiClient?: TaskApiClient; accountActions?: ReactNode; preferences?: TaskPreferences; onPreferencesChange?: (patch: Partial<TaskPreferences>) => Promise<void> }) {
  const api = apiClient ?? defaultApi;
  const initialPreferences = useRef(preferences).current;
  const serverPreferences = Boolean(onPreferencesChange);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [trash, setTrash] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [canAddSamples, setCanAddSamples] = useState(true);
  const [error, setError] = useState("");
  const [today, setToday] = useState("");
  const [view, setView] = useState<View>("all");
  const [project, setProject] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [priority, setPriority] = useState("all");
  const [layout, setLayout] = useState<"board" | "list" | "calendar">(initialPreferences?.layout ?? "board");
  const [sort, setSort] = useState<TaskPreferences["sort"]>(initialPreferences?.sort ?? "newest");
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [mobileNav, setMobileNav] = useState(false);
  const [editor, setEditor] = useState<{ task: Task | null; status: Status; id: string; dueDate?: string } | null>(null);
  const [projectEditor, setProjectEditor] = useState<{ project: Project | null; id: string } | null>(null);
  const [projectError, setProjectError] = useState("");
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [help, setHelp] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [browserAlerts, setBrowserAlerts] = useState(false);
  const [now, setNow] = useState(0);
  const notified = useRef(new Set<string>(initialPreferences?.notifiedKeys ?? []));
  const [clearSamples, setClearSamples] = useState(false);
  const [dragOver, setDragOver] = useState<Status | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const trashSearchRef = useRef<HTMLInputElement>(null);
  const inlineProjectIds = useRef(new Map<string, string>());
  const operation = useRef(false);
  const importNeedsRefresh = useRef(false);
  const projectMap = useMemo(() => new Map(projects.map(p => [p.id, p])), [projects]);
  const activeProjects = useMemo(() => projects.filter(p => !p.archivedAt), [projects]);
  const activeTasks = useMemo(() => tasks.filter(t => !t.deletedAt && !projectMap.get(t.projectId || "")?.archivedAt), [tasks, projectMap]);
  const selectedProject = project ? projectMap.get(project) : undefined;
  const isArchived = Boolean(selectedProject?.archivedAt);
  const isTaskView = view !== "projects" && view !== "trash";
  const color = (p: string | null) => projectMap.get(p || "")?.color || "green";

  const persistPreferences = useCallback((patch: Partial<TaskPreferences>) => {
    if (onPreferencesChange) void onPreferencesChange(patch).catch(() => setToast({ message: "Your preference could not be saved. Please try again.", error: true }));
  }, [onPreferencesChange]);

  const refresh = useCallback(async () => {
    if (preview) return;
    setSelectedIds(new Set()); setSelecting(false);
    setLoading(true);
    try { const result = await api<WorkspaceData>("/api/tasks"); setTasks(result.tasks); setTrash(result.trash); setProjects(result.projects); setCanAddSamples(result.canAddSamples); setError(""); } catch (err) { setError(err instanceof Error ? err.message : "Could not load your workspace."); } finally { setLoading(false); }
  }, [preview, api]);
  useEffect(() => {
    const d = localDate(); setToday(d);
    setNow(Date.now());
    if (serverPreferences) {
      setBrowserAlerts(Boolean(initialPreferences?.browserAlerts && typeof Notification !== "undefined" && Notification.permission === "granted"));
    } else {
      try { const saved = localStorage.getItem("daymark-layout"); if (saved === "list" || saved === "board" || saved === "calendar") setLayout(saved); } catch { /* Preferences are optional. */ }
      try { setBrowserAlerts(localStorage.getItem("daymark-browser-alerts") === "on" && typeof Notification !== "undefined" && Notification.permission === "granted"); const sent: string[] = JSON.parse(localStorage.getItem("daymark-notified") || "[]"); notified.current = new Set(Array.isArray(sent) ? sent : []); } catch { /* Optional preferences. */ }
    }
    if (preview) { const demoProjects = sampleProjects(d); setProjects(demoProjects); setTasks(sampleTasks(d).map(t => ({ ...t, projectId: demoProjects.find(p => p.name === t.project)?.id || null }))); setCanAddSamples(false); setLoading(false); } else void refresh();
    const interval = setInterval(() => { setToday(localDate()); setNow(Date.now()); }, 30000);
    const focus = () => { setToday(localDate()); setNow(Date.now()); };
    window.addEventListener("focus", focus);
    return () => { clearInterval(interval); window.removeEventListener("focus", focus); };
  }, [preview, refresh, serverPreferences, initialPreferences]);
  useEffect(() => { if (!toast || toast.undo || toast.undoMany || toast.error) return; const timer = setTimeout(() => setToast(null), 4200); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => {
    if (!browserAlerts || preview) return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") { setBrowserAlerts(false); return; }
    const due = activeTasks.filter(t => t.status !== "done" && t.reminderAt && !t.reminderDismissedAt && new Date(t.reminderAt).getTime() <= now && !notified.current.has(`${t.id}:${t.reminderAt}`));
    if (!due.length) return;
    try {
      const alert = new Notification(due.length === 1 ? "A little reminder from Daymark" : `${due.length} tasks need a moment`, { body: due.map(t => t.title).join(" · ").slice(0, 180), icon: "/favicon.svg", tag: "daymark-reminders" });
      alert.onclick = () => { window.focus(); setRemindersOpen(true); alert.close(); };
      due.forEach(t => notified.current.add(`${t.id}:${t.reminderAt}`));
      const notifiedKeys = [...notified.current].slice(-500);
      notified.current = new Set(notifiedKeys);
      if (serverPreferences) persistPreferences({ notifiedKeys });
      else try { localStorage.setItem("daymark-notified", JSON.stringify(notifiedKeys)); } catch { /* Browser preference only. */ }
    } catch { setBrowserAlerts(false); setToast({ message: "This browser couldn’t show an alert. Your reminders are still available inside Daymark.", error: true }); }
  }, [activeTasks, now, browserAlerts, preview, serverPreferences, persistPreferences]);

  const openEditor = useCallback((task: Task | null = null, status?: Status, dueDate?: string) => { if (operation.current || loading || (!task && isArchived) || (task && projectMap.get(task.projectId || "")?.archivedAt)) return; setSelectedIds(new Set()); setSelecting(false); setFormError(""); inlineProjectIds.current.clear(); setEditor({ task, status: status || (view === "completed" ? "done" : "todo"), id: task?.id || crypto.randomUUID(), dueDate }); }, [loading, view, isArchived, projectMap]);
  function openProjectEditor(current: Project | null = null) { if (operation.current || loading) return; clearSelection(); setProjectError(""); setProjectEditor({ project: current, id: current?.id || crypto.randomUUID() }); }
  useEffect(() => { setSelectedIds(new Set()); }, [view, project, query, priority, layout, isArchived]);
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (e.key === "Escape" && mobileNav) { setMobileNav(false); return; }
      if (e.key === "Escape" && selecting && !editor && !projectEditor && !help && !importOpen && !remindersOpen && !clearSamples && !operation.current) { e.preventDefault(); setSelectedIds(new Set()); setSelecting(false); return; }
      const target = e.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable='true']") || editor || projectEditor || help || importOpen || remindersOpen || clearSamples || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() === "n") { e.preventDefault(); openEditor(); }
      if (e.key === "/" && view !== "projects") { e.preventDefault(); (view === "trash" ? trashSearchRef : searchRef).current?.focus(); }
      if (e.key === "?") { e.preventDefault(); setHelp(true); }
    }
    window.addEventListener("keydown", keyboard); return () => window.removeEventListener("keydown", keyboard);
  }, [editor, projectEditor, help, importOpen, remindersOpen, clearSamples, openEditor, mobileNav, view, selecting]);

  function clearSelection() { setSelectedIds(new Set()); setSelecting(false); }
  function navigate(next: View, nextProject: string | null = null) { clearSelection(); setView(next); setProject(nextProject); setQuery(""); setPriority("all"); setMobileNav(false); }
  function setViewLayout(next: "board" | "list" | "calendar") { clearSelection(); setLayout(next); if (serverPreferences) persistPreferences({ layout: next }); else try { localStorage.setItem("daymark-layout", next); } catch { /* Optional. */ } }
  function setTaskSort(next: TaskPreferences["sort"]) { setSort(next); if (serverPreferences) persistPreferences({ sort: next }); }
  function saveBrowserAlerts(enabled: boolean) { setBrowserAlerts(enabled); if (serverPreferences) persistPreferences({ browserAlerts: enabled }); else try { localStorage.setItem("daymark-browser-alerts", enabled ? "on" : "off"); } catch { /* Optional. */ } }
  function upsert(task: Task) {
    setNow(Date.now());
    setTasks(prev => task.deletedAt ? prev.filter(t => t.id !== task.id) : prev.some(t => t.id === task.id) ? prev.map(t => t.id === task.id ? task : t) : [task, ...prev]);
    setTrash(prev => !task.deletedAt ? prev.filter(t => t.id !== task.id) : prev.some(t => t.id === task.id) ? prev.map(t => t.id === task.id ? task : t) : [task, ...prev]);
  }
  function upsertProject(updated: Project) {
    setProjects(prev => (prev.some(p => p.id === updated.id) ? prev.map(p => p.id === updated.id ? updated : p) : [...prev, updated]).sort((a, b) => a.name.localeCompare(b.name)));
    const rename = (rows: Task[]) => rows.map(t => t.projectId === updated.id ? { ...t, project: updated.name } : t);
    setTasks(rename); setTrash(rename);
  }
  async function createProject(draft: ProjectDraft, id: string): Promise<Project> {
    const existing = projects.find(p => p.name.trim().normalize("NFKC").toLowerCase() === draft.name.trim().normalize("NFKC").toLowerCase());
    if (existing) throw new Error(existing.archivedAt ? "A project with this name is archived. Restore it in Projects, or choose another name." : "A project with this name already exists. Choose another name.");
    let result: Project;
    if (preview) { const stamp = new Date().toISOString(); result = { ...draft, name: draft.name.trim(), id, createdAt: stamp, updatedAt: stamp, archivedAt: null, version: 1 }; }
    else result = (await api<{ project: Project }>("/api/projects", "POST", { ...draft, id })).project;
    upsertProject(result);
    return result;
  }
  async function resolveDraftProject(draft: TaskDraft): Promise<TaskDraft> {
    const existing = draft.projectId ? projectMap.get(draft.projectId) : projects.find(p => p.name.trim().normalize("NFKC").toLowerCase() === draft.project.trim().normalize("NFKC").toLowerCase());
    if (existing?.archivedAt) throw new Error("This project is archived. Restore it in Projects before adding or editing tasks.");
    if (draft.projectId && !existing) throw new Error("This project is no longer available. Refresh your workspace and try again.");
    const normalizedName = draft.project.trim().normalize("NFKC").toLowerCase();
    let creationId = inlineProjectIds.current.get(normalizedName);
    if (!creationId) { creationId = crypto.randomUUID(); inlineProjectIds.current.set(normalizedName, creationId); }
    const target = existing || await createProject({ name: draft.project, description: "", color: "green", targetDate: null }, creationId);
    return { ...draft, projectId: target.id, project: target.name };
  }
  async function saveProject(draft: ProjectDraft) {
    if (!projectEditor || operation.current) return;
    operation.current = true; setBusy("project-save"); setProjectError("");
    try {
      const current = projectEditor.project;
      let createdProject: Project | null = null;
      if (!current) createdProject = await createProject(draft, projectEditor.id);
      else {
        if (projects.some(p => p.id !== current.id && p.name.trim().normalize("NFKC").toLowerCase() === draft.name.trim().normalize("NFKC").toLowerCase())) throw new Error("A project with this name already exists. Choose another name.");
        const updated = preview ? { ...current, ...draft, name: draft.name.trim(), version: current.version + 1, updatedAt: new Date().toISOString() } : (await api<{ project: Project }>(`/api/projects/${encodeURIComponent(current.id)}`, "PATCH", { ...draft, version: current.version })).project;
        upsertProject(updated);
      }
      setProjectEditor(null); if (createdProject) navigate("all", createdProject.id); setToast({ message: current ? "Project details saved. Every task stays connected." : "Project created. Ready for your next idea." });
    } catch (err) { setProjectError(err instanceof Error ? err.message : "Could not save this project."); }
    finally { operation.current = false; setBusy(null); }
  }
  async function archiveProject(current: Project) {
    if (operation.current) return;
    clearSelection();
    operation.current = true; setBusy("project-archive");
    try {
      const archived = !current.archivedAt;
      const stamp = new Date().toISOString();
      const updated = preview ? { ...current, archivedAt: archived ? stamp : null, updatedAt: stamp, version: current.version + 1 } : (await api<{ project: Project }>(`/api/projects/${encodeURIComponent(current.id)}`, "PATCH", { archived, version: current.version })).project;
      upsertProject(updated);
      setToast({ message: archived ? "Project archived. Its tasks are kept in Projects → Archived." : "Project restored. Its tasks are back in your workspace." });
    } catch (err) { setToast({ message: err instanceof Error ? err.message : "Could not update this project.", error: true }); }
    finally { operation.current = false; setBusy(null); }
  }
  function spawnPreviewNext(task: Task) {
    if (!task.dueDate || task.recurrence === "none" || [...tasks, ...trash].some(t => t.generatedFrom === task.id)) return;
    const nextDate = nextOccurrenceDate(task.dueDate, task.recurrence, task.repeatAnchorDay);
    if (!nextDate) return;
    upsert({ ...task, id: crypto.randomUUID(), status: "todo", dueDate: nextDate, subtasks: task.subtasks.map(s => ({ ...s, done: false })), version: 1, generatedFrom: task.id, completedAt: null, deletedAt: null, createdAt: task.updatedAt, reminderAt: shiftedReminder(task.reminderAt, task.dueDate, nextDate), reminderDismissedAt: null });
  }
  async function update(task: Task, patch: Partial<TaskDraft> & { restore?: boolean; dismissReminder?: boolean }, remove = false): Promise<Task> {
    if (preview) {
      const stamp = new Date().toISOString();
      const { restore, dismissReminder, ...fields } = patch;
      const merged = { ...task, ...fields };
      if (merged.reminderAt && task.reminderAt && Date.parse(merged.reminderAt) === Date.parse(task.reminderAt)) merged.reminderAt = task.reminderAt;
      const result: Task = { ...merged, version: task.version + 1, updatedAt: stamp, deletedAt: remove ? stamp : restore ? null : task.deletedAt,
        completedAt: merged.status === "done" ? task.completedAt || stamp : null,
        subtasks: merged.status === "done" ? merged.subtasks.map(s => ({ ...s, done: true })) : merged.subtasks,
        repeatAnchorDay: merged.dueDate !== task.dueDate || merged.recurrence !== task.recurrence ? merged.dueDate ? Number(merged.dueDate.slice(8)) : null : task.repeatAnchorDay,
        reminderDismissedAt: dismissReminder ? stamp : merged.reminderAt !== task.reminderAt ? null : task.reminderDismissedAt,
      };
      if (!remove && !restore && task.status !== "done" && result.status === "done") spawnPreviewNext(result);
      return result;
    }
    const data = await api<{ task: Task; nextTask: Task | null }>(`/api/tasks/${encodeURIComponent(task.id)}`, remove ? "DELETE" : "PATCH", { ...patch, version: task.version });
    if (data.nextTask) upsert(data.nextTask);
    return data.task;
  }
  async function changeStatus(task: Task, status: Status) {
    if (operation.current || task.status === status || projectMap.get(task.projectId || "")?.archivedAt) return;
    operation.current = true; setBusy(task.id);
    try { const result = await update(task, { status }); upsert(result); setToast({ message: status === "done" ? task.recurrence !== "none" ? "Task completed. The next occurrence is ready." : "One less thing. Nicely done!" : "Task status updated." }); } catch (err) { setToast({ message: err instanceof Error ? err.message : "Could not update your task.", error: true }); } finally { setBusy(null); operation.current = false; }
  }
  async function save(draft: TaskDraft) {
    if (!editor || operation.current) return;
    operation.current = true; setBusy("save"); setFormError("");
    try {
      draft = await resolveDraftProject(draft);
      let result: Task;
      if (editor.task) result = await update(editor.task, draft);
      else if (preview) { const stamp = new Date().toISOString(); result = { ...draft, id: editor.id, createdAt: stamp, updatedAt: stamp, completedAt: draft.status === "done" ? stamp : null, deletedAt: null, version: 1, isSample: false, repeatAnchorDay: draft.dueDate ? Number(draft.dueDate.slice(8)) : null, generatedFrom: null, reminderDismissedAt: null, subtasks: draft.status === "done" ? draft.subtasks.map(s => ({ ...s, done: true })) : draft.subtasks }; if (result.status === "done") spawnPreviewNext(result); }
      else { const data = await api<{ task: Task; nextTask: Task | null }>("/api/tasks", "POST", { ...draft, id: editor.id }); result = data.task; if (data.nextTask) upsert(data.nextTask); }
      upsert(result); setCanAddSamples(false); setEditor(null); setToast({ message: editor.task ? "Changes saved. You’re all set." : "Task created. A good place to start." });
    } catch (err) { setFormError(err instanceof Error ? err.message : "Could not save your task."); } finally { setBusy(null); operation.current = false; }
  }
  async function removeTask(task: Task) {
    if (operation.current) return;
    operation.current = true; setBusy("delete"); setFormError("");
    try { const deleted = await update(task, {}, true); upsert(deleted); setEditor(null); setToast({ message: "Task moved to Trash. You can restore it anytime.", undo: deleted }); } catch (err) { setFormError(err instanceof Error ? err.message : "Could not delete your task."); } finally { setBusy(null); operation.current = false; }
  }
  async function undoDelete(task: Task) {
    if (operation.current) return; operation.current = true; setBusy("undo");
    try { const restored = await update(task, { restore: true }); upsert(restored); setToast({ message: projectMap.get(restored.projectId || "")?.archivedAt ? "Task restored to its archived project. Restore the project to resume work." : "Task restored, right where it belongs." }); } catch (err) { setToast({ message: err instanceof Error ? err.message : "Could not restore the task.", error: true, undo: task }); } finally { setBusy(null); operation.current = false; }
  }
  async function applyBulk(action: BulkAction, selection: Task[]): Promise<boolean> {
    if (operation.current || loading || !selection.length || selection.length > MAX_BULK_TASKS) return false;
    operation.current = true; setBusy("bulk");
    try {
      const result: BulkResult = preview
        ? applyPreviewBulk([...tasks, ...trash], projects, selection, action)
        : await api<BulkResult>("/api/tasks/bulk", "POST", { items: selection.map(t => ({ id: t.id, version: t.version })), action });
      setTasks(result.tasks); setTrash(result.trash); setProjects(result.projects); setCanAddSamples(result.canAddSamples); setNow(Date.now()); setError(""); clearSelection();
      const count = result.changedCount;
      const label = `${count} ${count === 1 ? "task" : "tasks"}`;
      let message = "The selected tasks already have this value.";
      if (count) {
        if (action.type === "delete") message = `${label} moved to Trash.`;
        else if (action.type === "restore") {
          const archived = result.tasks.some(t => result.affectedIds.includes(t.id) && result.projects.find(p => p.id === t.projectId)?.archivedAt);
          message = `${label} restored.${archived ? " Tasks in archived projects stay archived." : ""}`;
        } else if (action.type === "move") message = `${label} moved to ${result.projects.find(p => p.id === action.projectId)?.name || "the selected project"}.`;
        else if (action.type === "priority") message = `${label} set to ${action.priority} priority.`;
        else message = action.status === "done" ? `${label} completed.` : `${label} moved to ${STATUSES.find(s => s.id === action.status)?.label}.`;
        if (result.nextTaskIds.length) message += ` ${result.nextTaskIds.length} next ${result.nextTaskIds.length === 1 ? "occurrence is" : "occurrences are"} ready.`;
      }
      setToast({ message, ...(action.type === "delete" && count ? { undoMany: result.trash.filter(t => result.affectedIds.includes(t.id)) } : {}) });
      return true;
    } catch (err) {
      const knownRejection = preview || (err instanceof ApiRequestError && err.status >= 400 && err.status < 500);
      setToast({ message: knownRejection ? `${err instanceof Error ? err.message : "Could not update the selected tasks."}${err instanceof Error && err.message.includes("No tasks were changed") ? "" : " No tasks in this selection were changed."}` : "We couldn’t confirm the bulk update. Refresh your workspace to check its saved state before trying again.", error: true, refresh: !preview });
      return false;
    } finally { setBusy(null); operation.current = false; }
  }
  async function manageSamples(remove = false) {
    if (operation.current) return; operation.current = true; setBusy("samples");
    try {
      if (preview) { const stamp = new Date().toISOString(); tasks.filter(t => t.isSample).forEach(t => upsert({ ...t, deletedAt: stamp, updatedAt: stamp, version: t.version + 1 })); }
      else { await api("/api/tasks/sample", remove ? "DELETE" : "POST", remove ? undefined : { today }); await refresh(); }
      setClearSamples(false); setCanAddSamples(false); setToast({ message: remove ? "Samples cleared. Make this space your own." : "Sample tasks added. Feel free to explore." });
    } catch (err) { setToast({ message: err instanceof Error ? err.message : "Could not update sample tasks.", error: true }); } finally { setBusy(null); operation.current = false; }
  }
  function exportTasks() {
    const blob = new Blob([JSON.stringify({ app: "Daymark", schemaVersion: 2, exportedAt: new Date().toISOString(), projects, tasks, trash }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = `daymark-tasks-${today}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); setToast({ message: "Your task backup is ready to download." });
  }

  async function previewBackup(backup: WorkspaceBackup): Promise<ImportPreview> {
    if (operation.current || loading) throw new Error("Wait for your workspace to finish loading or saving, then review the backup again.");
    operation.current = true; setBusy("import-review");
    try {
      if (preview) return (await buildImportPlan(backup, { projects, tasks, trash }, "preview")).preview;
      if (importNeedsRefresh.current) {
        const workspace = await api<WorkspaceData>("/api/tasks");
        setTasks(workspace.tasks); setTrash(workspace.trash); setProjects(workspace.projects); setCanAddSamples(workspace.canAddSamples); setNow(Date.now()); setError(""); setToast(null);
        importNeedsRefresh.current = false;
      }
      return await api<ImportPreview>("/api/workspace/import", "POST", { phase: "preview", backup });
    } finally { operation.current = false; setBusy(null); }
  }

  async function importBackup(backup: WorkspaceBackup, previewToken: string): Promise<void> {
    if (operation.current || loading) throw new Error("Wait for your workspace to finish loading or saving, then review the backup again.");
    operation.current = true; setBusy("import-apply");
    try {
      let result: WorkspaceData & { summary: ImportPreview["summary"] };
      if (preview) {
        const plan = await buildImportPlan(backup, { projects, tasks, trash }, "preview");
        if (plan.preview.token !== previewToken) throw new Error("Your workspace changed after the preview. Review the backup again before importing.");
        const allTasks = [...tasks, ...trash, ...plan.addedTasks];
        result = {
          tasks: allTasks.filter(task => !task.deletedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
          trash: allTasks.filter(task => !!task.deletedAt).sort((a, b) => b.deletedAt!.localeCompare(a.deletedAt!)),
          projects: [...projects, ...plan.addedProjects], canAddSamples: allTasks.length === 0, summary: plan.preview.summary,
        };
      } else result = await api<WorkspaceData & { summary: ImportPreview["summary"] }>("/api/workspace/import", "POST", { phase: "apply", backup, previewToken });
      setTasks(result.tasks); setTrash(result.trash); setProjects(result.projects); setCanAddSamples(result.canAddSamples); setNow(Date.now()); setError("");
      importNeedsRefresh.current = false;
      setImportOpen(false); navigate("all");
      const summary = result.summary;
      const count = summary.tasksToAdd + summary.trashToAdd;
      const parts = [count ? `${count} ${count === 1 ? "task" : "tasks"}` : "", summary.projectsToAdd ? `${summary.projectsToAdd} ${summary.projectsToAdd === 1 ? "project" : "projects"}` : ""].filter(Boolean);
      setToast({ message: `${parts.length ? `Imported ${parts.join(" and ")}.` : "This backup is already in your workspace."}${summary.trashToAdd ? ` ${summary.trashToAdd} ${summary.trashToAdd === 1 ? "task is" : "tasks are"} in Trash.` : ""}${summary.archivedTasksToAdd ? " Archived tasks stay under Projects." : ""}` });
    } catch (err) {
      importNeedsRefresh.current = !preview;
      if (!preview && !(err instanceof ApiRequestError && err.status >= 400 && err.status < 500)) {
        setToast({ message: "We couldn’t confirm the import. Review the backup again or refresh your workspace to check its saved state.", error: true, refresh: true });
        throw new Error("We couldn’t confirm the import. Review this backup again to check what is still missing before trying to import.");
      }
      throw err;
    } finally { operation.current = false; setBusy(null); }
  }

  async function toggleBrowserAlerts() {
    if (browserAlerts) { saveBrowserAlerts(false); return; }
    if (typeof Notification === "undefined") { setToast({ message: "This browser doesn’t support these alerts. In-app reminders are still available.", error: true }); return; }
    try {
      const permission = await Notification.requestPermission();
      if (permission === "granted") { saveBrowserAlerts(true); setToast({ message: "Browser alerts are on while Daymark is open." }); }
      else setToast({ message: "Browser alerts weren’t enabled. Your in-app reminders will still be here." });
    } catch { setToast({ message: "Browser alerts aren’t available here. Use the reminder bell inside Daymark.", error: true }); }
  }
  async function dismissReminder(task: Task) {
    if (operation.current) return; operation.current = true; setBusy("reminder");
    try { upsert(await update(task, { dismissReminder: true })); }
    catch (err) { setToast({ message: err instanceof Error ? err.message : "Could not dismiss the reminder.", error: true }); }
    finally { setBusy(null); operation.current = false; }
  }

  const complete = activeTasks.filter(t => t.status === "done").length;
  const dueReminders = activeTasks.filter(t => t.status !== "done" && t.reminderAt && !t.reminderDismissedAt && new Date(t.reminderAt).getTime() <= now);
  const dueToday = activeTasks.filter(t => t.status !== "done" && t.dueDate === today).length;
  const overdue = activeTasks.filter(t => t.status !== "done" && t.dueDate && t.dueDate < today).length;
  const upcoming = activeTasks.filter(t => t.status !== "done" && t.dueDate && t.dueDate > today).length;
  const progress = activeTasks.length ? Math.round(complete / activeTasks.length * 100) : 0;
  const scopedTasks = useMemo(() => selectedProject ? tasks.filter(t => t.projectId === selectedProject.id) : activeTasks, [tasks, activeTasks, selectedProject]);
  const overview = {
    open: scopedTasks.filter(t => t.status !== "done").length,
    inProgress: scopedTasks.filter(t => t.status === "in_progress").length,
    complete: scopedTasks.filter(t => t.status === "done").length,
    dueToday: scopedTasks.filter(t => t.status !== "done" && t.dueDate === today).length,
    overdue: scopedTasks.filter(t => t.status !== "done" && t.dueDate && t.dueDate < today).length,
  };
  const filtered = useMemo(() => {
    const search = query.trim().toLowerCase();
    return scopedTasks.filter(t => {
      if (view === "today" && !(t.status !== "done" && t.dueDate && t.dueDate <= today)) return false;
      if (view === "upcoming" && !(t.status !== "done" && t.dueDate && t.dueDate > today)) return false;
      if (view === "completed" && t.status !== "done") return false;
      return (priority === "all" || t.priority === priority) && (!search || `${t.title} ${t.description} ${t.project}`.toLowerCase().includes(search));
    }).sort((a, b) => sort === "priority" ? priorityWeight[a.priority] - priorityWeight[b.priority] || (a.dueDate || "9999").localeCompare(b.dueDate || "9999") : sort === "due" ? (a.dueDate || "9999").localeCompare(b.dueDate || "9999") : b.createdAt.localeCompare(a.createdAt));
  }, [scopedTasks, query, view, priority, sort, today]);
  const selectedTasks = useMemo(() => filtered.filter(t => selectedIds.has(t.id)), [filtered, selectedIds]);
  const orderedForSelection = layout === "board" ? STATUSES.flatMap(status => filtered.filter(task => task.status === status.id)) : filtered;
  const firstVisible = orderedForSelection.slice(0, MAX_BULK_TASKS);
  const allVisibleSelected = firstVisible.length > 0 && firstVisible.every(t => selectedIds.has(t.id));
  function toggleSelected(task: Task) {
    if (operation.current) return;
    setSelectedIds(previous => {
      const next = new Set(filtered.filter(t => previous.has(t.id)).map(t => t.id));
      if (next.has(task.id)) next.delete(task.id);
      else if (next.size < MAX_BULK_TASKS) next.add(task.id);
      return next;
    });
  }
  function toggleSelectionMode() {
    if (operation.current || loading || isArchived) return;
    if (selecting) clearSelection();
    else { if (layout === "calendar") setViewLayout("list"); setSelectedIds(new Set()); setSelecting(true); }
  }
  const hasFilters = Boolean(query || priority !== "all");
  const firstName = displayName.split(/[\s._-]/)[0];
  const title = selectedProject?.name || VIEW_NAMES[view];
  const dateText = today ? new Date(`${today}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }) : "";
  const nav = [{ id: "all" as View, icon: LayoutGrid, count: activeTasks.length }, { id: "today" as View, icon: Sun, count: dueToday + overdue }, { id: "upcoming" as View, icon: CalendarClock, count: upcoming }, { id: "completed" as View, icon: CheckCircle2, count: complete }, { id: "projects" as View, icon: Folder, count: activeProjects.length }, { id: "trash" as View, icon: Trash2, count: trash.length }];

  return <div className="app-shell">
    <a className="skip-link" href="#main">Skip to workspace</a>
    {mobileNav && <button className="nav-backdrop" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
    <aside className={`sidebar ${mobileNav ? "sidebar-open" : ""}`} aria-label="Workspace navigation">
      <a href="/" className="brand" aria-label="Daymark home"><span className="brand-icon"><Check strokeWidth={3} size={24} /><span /></span><span>daymark<span className="brand-period">.</span></span></a>
      <div className="workspace-label"><span className="workspace-icon"><Leaf size={18} /></span><div><strong>Personal workspace</strong><span>A little space to focus</span></div></div>
      <p className="nav-label">WORKSPACE</p>
      <nav>{nav.map(({ id, icon: Icon, count }) => <button key={id} className={`nav-item ${view === id && project === null ? "active" : ""}`} aria-current={view === id && project === null ? "page" : undefined} onClick={() => navigate(id)}><Icon size={19} /><span>{VIEW_NAMES[id]}</span><span className="nav-count">{count}</span></button>)}</nav>
      <div className="projects-heading"><p className="nav-label">YOUR PROJECTS</p><button className="icon-button" aria-label="Create a project" disabled={loading || !!busy} onClick={() => openProjectEditor()}><Plus size={17} /></button></div>
      <nav className="project-nav">{activeProjects.map(p => <button key={p.id} className={`nav-item ${project === p.id ? "active" : ""}`} onClick={() => navigate("all", p.id)} aria-current={project === p.id ? "page" : undefined}><span className={`project-square ${p.color}`} /><span className="project-name">{p.name}</span><span className="nav-count">{tasks.filter(t => t.projectId === p.id).length}</span></button>)}{!activeProjects.length && !loading && <button className="sidebar-empty-project" disabled={!!busy} onClick={() => openProjectEditor()}>Create your first project</button>}</nav>
      <div className="sidebar-bottom"><div className="momentum"><span className="momentum-icon"><Sparkles size={19} /></span><h3>Small steps add up.</h3><p>You’ve completed <strong>{complete} of {activeTasks.length}</strong> tasks in active projects. Keep your momentum going.</p><div className="progress-track" role="progressbar" aria-label="Tasks completed" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><span style={{ width: `${progress}%` }} /></div><div className="progress-label"><span>Your progress</span><strong>{progress}%</strong></div></div><button className="help-button" onClick={() => setHelp(true)}><CircleHelp size={18} /><span>A little help</span><kbd>?</kbd></button><div className="sidebar-profile"><span className="avatar">{preview ? "Y" : firstName.slice(0, 1).toUpperCase()}</span><div><strong>{preview ? "Your workspace" : displayName}</strong><span><ShieldCheck size={12} />{preview ? "Interactive demo" : "Private account data"}</span></div></div></div>
    </aside>

    <div className="main-shell">
      <header className={`topbar${accountActions ? " has-account-actions" : ""}`}><div className="breadcrumb"><button className="icon-button mobile-menu" aria-label="Open navigation" aria-expanded={mobileNav} onClick={() => setMobileNav(true)}><Menu size={21} /></button><span className="breadcrumb-root">Workspace</span><ChevronRight size={14} /><span>{title}</span></div><div className="topbar-right"><span className="top-date"><CalendarDays size={16} />{dateText}</span><span className="top-divider" />{!preview && <button className="icon-button" aria-label="Refresh workspace" disabled={loading || !!busy} onClick={() => void refresh()}><RefreshCw size={18} /></button>}<button className="icon-button reminder-top-button" aria-label={`Reminders${dueReminders.length ? `, ${dueReminders.length} due` : ""}`} onClick={() => setRemindersOpen(true)}><Bell size={19} />{dueReminders.length > 0 && <span className="reminder-count">{dueReminders.length}</span>}</button><button className="icon-button" aria-label="Help and keyboard shortcuts" onClick={() => setHelp(true)}><CircleHelp size={20} /></button>{accountActions}<span className="avatar small">{preview ? "Y" : firstName.slice(0, 1).toUpperCase()}</span></div></header>
      <main id="main" className="main-content">
        {preview && <div className="preview-banner"><span><Sparkles size={16} /> Interactive preview · Changes reset on refresh.</span><a href="/login" target="_top">Sign in to save your workspace</a></div>}
        <section className="page-heading">
          <div><p className="greeting"><span className="greeting-line" />YOUR DAY, A LITTLE MORE ORGANIZED</p><h1>{view === "all" && project === null ? "Make space for progress." : title}<span className="heading-spark"><Sparkles size={25} strokeWidth={1.5} /></span></h1><p className="subtitle">{selectedProject ? selectedProject.description || "One project. Clear next steps. You’ve got this." : view === "projects" ? "Give every idea a home. See what’s moving and what needs a little attention." : view === "trash" ? "A second chance for tasks you’ve set aside." : view === "today" ? "Your unfinished tasks due today, plus anything overdue." : view === "upcoming" ? "A little planning today. A little more breathing room tomorrow." : view === "completed" ? "Take a moment to see how far you’ve come." : "Big ideas, small steps. Bring it all together in one place."}</p></div>
          {isTaskView && <button className="button primary new-task" disabled={loading || !!busy || isArchived} onClick={() => openEditor()}><Plus size={19} /> New task <kbd>N</kbd></button>}
        </section>
        {error && <div className="error-banner" role="alert"><span>{error}</span><button className="text-button" disabled={loading || !!busy} onClick={() => void refresh()}><RefreshCw size={15} />Try again</button></div>}
        {loading ? <div className="loading-state"><LoaderCircle size={24} className="spin" /><p>Gathering your workspace…</p></div> : <>
          {view === "projects" && <ProjectsView projects={projects} tasks={tasks} today={today} busy={!!busy} onOpen={p => navigate("all", p.id)} onCreate={() => openProjectEditor()} onEdit={p => openProjectEditor(p)} onArchive={p => void archiveProject(p)} />}
          {view === "trash" && <TrashView tasks={trash} projects={projects} today={today} busy={!!busy} preview={preview} searchRef={trashSearchRef} onRestore={task => void undoDelete(task)} onBulkRestore={selection => applyBulk({ type: "restore" }, selection)} />}
          {isTaskView && <>
            {selectedProject && <section className={`project-detail-bar ${isArchived ? "archived" : ""}`} aria-label="Project details"><div><span className={`project-square ${selectedProject.color}`} /><span>{isArchived ? "Archived project" : "Active project"}</span><span className="project-target"><CalendarDays size={15} />{selectedProject.targetDate ? `Project target: ${dateLabel(selectedProject.targetDate, today)}` : "No project target date"}</span></div><div><button className="text-button" disabled={!!busy} onClick={() => openProjectEditor(selectedProject)}><Pencil size={14} />Edit project</button><button className="text-button" disabled={!!busy} onClick={() => void archiveProject(selectedProject)}>{isArchived ? <ArchiveRestore size={15} /> : <Archive size={15} />}{isArchived ? "Restore project" : "Archive project"}</button></div>{isArchived && <p>These tasks are kept here and paused in your main workspace. Restore the project to edit tasks and resume reminders.</p>}</section>}
            <section className="stats-grid" aria-label={selectedProject ? "Project overview" : "Workspace overview"}>
              <div className="stat-card"><div className="stat-top"><span>Open tasks</span><span className="stat-icon green"><LayoutGrid size={18} /></span></div><div className="stat-bottom"><strong>{overview.open}</strong><span>Room for possibility</span></div></div>
              <div className="stat-card"><div className="stat-top"><span>In progress</span><span className="stat-icon amber"><Clock3 size={18} /></span></div><div className="stat-bottom"><strong>{overview.inProgress}</strong><span>Good things in motion</span></div></div>
              <div className="stat-card"><div className="stat-top"><span>Completed</span><span className="stat-icon violet"><CheckCheck size={18} /></span></div><div className="stat-bottom"><strong>{overview.complete}</strong><span>Every win counts</span></div></div>
              <div className="stat-card"><div className="stat-top"><span>Due today</span><span className="stat-icon coral"><Sun size={18} /></span></div><div className="stat-bottom"><strong>{overview.dueToday}</strong><span>{overview.overdue ? `${overview.overdue} overdue to revisit` : "One thing at a time"}</span></div></div>
            </section>
            {dueReminders.length > 0 && !isArchived && <div className="reminder-callout"><span><BellRing size={17} />{dueReminders.length === 1 ? "One task could use a moment of your attention." : `${dueReminders.length} tasks could use a moment of your attention.`}</span><button onClick={() => setRemindersOpen(true)}>Review reminders</button></div>}
            <section className="tasks-section" aria-labelledby="tasks-heading">
              <div className="section-heading"><div className="section-title"><h2 id="tasks-heading">{title}</h2><span className="total-badge">{filtered.length}</span></div><div className="section-actions">{!isArchived && <button className="bulk-select-button" aria-pressed={selecting} disabled={!!busy || (!selecting && !filtered.length)} onClick={toggleSelectionMode}>{selecting ? <X size={16} /> : <SquareCheckBig size={16} />}{selecting ? "Cancel selection" : "Select tasks"}</button>}<button className="export-button backup-import-button" aria-label="Import workspace backup" disabled={loading || !!busy} onClick={() => { clearSelection(); setImportOpen(true); }}><Upload size={16} /><span>Import</span></button><button className="export-button" aria-label="Export workspace as JSON" disabled={loading || !!busy || (!tasks.length && !trash.length && !projects.length)} onClick={exportTasks}><Download size={16} /><span>Export</span></button><div className="view-switch" aria-label="Task view"><button aria-pressed={layout === "board"} onClick={() => setViewLayout("board")}><LayoutGrid size={16} />Board</button><button aria-pressed={layout === "list"} onClick={() => setViewLayout("list")}><List size={17} />List</button><button aria-pressed={layout === "calendar"} onClick={() => setViewLayout("calendar")}><CalendarDays size={16} />Calendar</button></div></div></div>
              <div className="toolbar"><div className="search-box"><Search size={18} /><input ref={searchRef} aria-label="Search tasks" placeholder="Search your tasks…" value={query} onChange={e => setQuery(e.target.value)} />{query ? <button className="clear-search" aria-label="Clear search" onClick={() => setQuery("")}><X size={15} /></button> : <kbd>/</kbd>}</div><div className="toolbar-filters"><div className="filter-select"><SlidersHorizontal size={16} /><select aria-label="Filter by priority" value={priority} onChange={e => setPriority(e.target.value)}><option value="all">All priorities</option><option value="high">High priority</option><option value="medium">Medium priority</option><option value="low">Low priority</option></select><ChevronDown size={14} /></div><div className="filter-select sort-select"><ArrowDownWideNarrow size={16} /><select aria-label="Sort tasks" value={sort} onChange={e => setTaskSort(e.target.value as TaskPreferences["sort"])}><option value="newest">Newest first</option><option value="due">Due date</option><option value="priority">Priority</option></select><ChevronDown size={14} /></div></div></div>
              {selecting && !isArchived && <BulkToolbar selectedCount={selectedTasks.length} visibleCount={filtered.length} allVisibleSelected={allVisibleSelected} busy={!!busy} projects={activeProjects} mode="tasks" onSelectVisible={() => setSelectedIds(new Set(firstVisible.map(t => t.id)))} onClear={() => setSelectedIds(new Set())} onAction={action => void applyBulk(action, selectedTasks)} />}
              {hasFilters && <div className="active-filters"><span>Showing {filtered.length} matching {filtered.length === 1 ? "task" : "tasks"}{selectedProject ? ` in ${selectedProject.name}` : ""}</span><button className="text-button" onClick={() => { setQuery(""); setPriority("all"); }}>Clear filters <X size={12} /></button></div>}
              {layout === "calendar" && today ? <CalendarView tasks={filtered} today={today} busy={!!busy || isArchived} onEdit={t => openEditor(t)} onCreate={date => { setView("all"); setQuery(""); setPriority("all"); openEditor(null, "todo", date); }} /> : !scopedTasks.length && view === "all" && !hasFilters && !error ? <div className="welcome-empty"><div className="empty-art"><div className="art-card"><span /><span /><span /><div><Check size={25} /></div></div><Sparkles className="art-spark" size={24} /></div><p className="eyebrow">{isArchived ? "SAFELY SET ASIDE" : "A FRESH START"}</p><h3>{isArchived ? "No tasks in this project." : selectedProject ? "Your project starts here." : "A clear mind starts here."}</h3><p>{isArchived ? "Restore the project when you’re ready to add tasks." : selectedProject ? "Add the first step. Let the rest take shape." : "Big plans or everyday little things. Give your first task a place to land."}</p>{!isArchived && <button className="button primary" disabled={!!busy} onClick={() => openEditor()}><Plus size={18} /> Create your first task</button>}{canAddSamples && !selectedProject && <button className="text-button sample-button" disabled={!!busy} onClick={() => void manageSamples()}>{busy === "samples" ? "Adding samples…" : "Or explore with sample tasks"}</button>}</div> : !filtered.length ? <div className="empty-state"><span className="empty-icon">{view === "completed" ? <CheckCircle2 size={30} /> : view === "today" ? <Sun size={30} /> : <Search size={30} />}</span><h3>{hasFilters ? "No tasks found. A fresh search?" : view === "today" ? "A little breathing room." : view === "upcoming" ? "Nothing on the horizon yet." : "Your next win is on its way."}</h3><p>{hasFilters ? "Try another keyword or clear your filters." : view === "today" ? "You’re all caught up on tasks due today and overdue." : view === "upcoming" ? "Add a due date to a task to see it here." : "Completed tasks will be waiting for you here."}</p><button className="button secondary" onClick={() => hasFilters ? (setQuery(""), setPriority("all")) : navigate("all")}>{hasFilters ? "Clear filters" : "See all tasks"}</button></div> : layout === "board" ? <div className="board">{STATUSES.filter(s => view !== "completed" || s.id === "done").map(status => <section key={status.id} className={`board-column column-${status.id} ${dragOver === status.id ? "drag-over" : ""}`} onDragOver={e => { if (!isArchived && !selecting && e.dataTransfer.types.includes("text/task-id")) { e.preventDefault(); setDragOver(status.id); } }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(null); }} onDrop={e => { e.preventDefault(); setDragOver(null); const task = tasks.find(t => t.id === e.dataTransfer.getData("text/task-id")); if (task && !isArchived && !selecting) void changeStatus(task, status.id); }} aria-label={status.label}><header className="column-heading"><div><span className={`status-marker ${status.id}`}>{status.id === "done" ? <Check size={11} strokeWidth={3} /> : status.id === "in_progress" ? <span /> : null}</span><h3>{status.label}</h3><span>{filtered.filter(t => t.status === status.id).length}</span></div>{!isArchived && <button className="icon-button small-icon" disabled={!!busy} aria-label={`Add ${status.label.toLowerCase()} task`} onClick={() => openEditor(null, status.id)}><Plus size={17} /></button>}</header><div className="column-tasks">{filtered.filter(t => t.status === status.id).map(t => <TaskCard key={t.id} task={t} today={today} projectColor={color(t.projectId)} busy={!!busy || isArchived} selecting={selecting} selected={selectedIds.has(t.id)} selectionFull={selectedTasks.length >= MAX_BULK_TASKS} onSelect={() => toggleSelected(t)} onEdit={() => openEditor(t)} onStatus={s => void changeStatus(t, s)} />)}{!isArchived && <button className="add-column-task" disabled={!!busy} onClick={() => openEditor(null, status.id)}><Plus size={16} /> Add task</button>}</div></section>)}</div> : <div className="task-list"><div className="list-heading"><span>TASK / PROJECT</span><span>DUE DATE / STATUS</span></div>{filtered.map(t => <TaskCard key={t.id} task={t} today={today} projectColor={color(t.projectId)} busy={!!busy || isArchived} list selecting={selecting} selected={selectedIds.has(t.id)} selectionFull={selectedTasks.length >= MAX_BULK_TASKS} onSelect={() => toggleSelected(t)} onEdit={() => openEditor(t)} onStatus={s => void changeStatus(t, s)} />)}{!isArchived && <button className="add-column-task" disabled={!!busy} onClick={() => openEditor()}><Plus size={16} />Add a task</button>}</div>}
            </section>
          </>}
        </>}
        <footer className="workspace-footer"><span><Leaf size={14} /> A little focus. A lot of progress.</span>{tasks.some(t => t.isSample) && <button className="text-button" disabled={loading || !!busy} onClick={() => setClearSamples(true)}>Clear sample tasks</button>}<span className="save-label"><ShieldCheck size={13} />{preview ? "Preview workspace" : loading ? "Loading your workspace…" : error ? "Workspace connection unavailable" : busy ? "Saving changes…" : "Saved in your private workspace"}</span></footer>
      </main>
    </div>

    {importOpen && <Modal title="Bring your tasks back." wide onClose={() => setImportOpen(false)} locked={!!busy}><BackupImport preview={preview} busy={!!busy} onPreview={previewBackup} onImport={importBackup} onClose={() => setImportOpen(false)} /></Modal>}
    {editor && <Modal title={editor.task ? "A little fine-tuning." : "What’s on your mind?"} wide onClose={() => setEditor(null)} locked={!!busy}><TaskForm key={editor.id} task={editor.task} initialStatus={editor.status} initialDueDate={editor.dueDate ?? (view === "today" ? today : view === "upcoming" ? offsetDate(today, 1) : null)} project={project} today={today} projects={activeProjects} saving={!!busy} error={formError} onSave={draft => void save(draft)} onDelete={task => void removeTask(task)} onClose={() => setEditor(null)} /></Modal>}
    {projectEditor && <Modal title={projectEditor.project ? "Shape your project." : "Give your idea a home."} onClose={() => setProjectEditor(null)} locked={!!busy}><ProjectForm key={projectEditor.id} project={projectEditor.project} saving={!!busy} error={projectError} onSave={draft => void saveProject(draft)} onClose={() => setProjectEditor(null)} /></Modal>}
    {remindersOpen && <Modal title="A gentle nudge." onClose={() => setRemindersOpen(false)}><ReminderCenter tasks={activeTasks} now={now} alertsEnabled={browserAlerts} busy={!!busy} onEnable={() => void toggleBrowserAlerts()} onEdit={task => { setRemindersOpen(false); openEditor(task); }} onDismiss={task => void dismissReminder(task)} /></Modal>}
    {help && <Modal title="Make yourself at home." onClose={() => setHelp(false)}><div className="help-content"><p>Daymark gives your tasks a little structure, so you can focus on what matters.</p><div className="help-row"><span><Plus size={19} />Create a task</span><kbd>N</kbd></div><div className="help-row"><span><Search size={19} />Search your tasks</span><kbd>/</kbd></div><div className="help-row"><span><X size={19} />Close a dialog</span><kbd>Esc</kbd></div><p>Click a task title to edit its details. Change its status from the card, or drag it to another board column on desktop.</p><p><strong>Today</strong> includes unfinished tasks due today and overdue. <strong>Upcoming</strong> shows tasks with a future due date.</p><p>Use <strong>Projects</strong> to create a project before adding tasks, set a target date, and see progress. Rename it without moving tasks. Archive finished or paused projects to hide their tasks from active views and reminders; restore them from the Archived tab.</p><p>Choose <strong>Select tasks</strong> in Board or List to update up to 50 matching tasks together. Change status or priority, move them to a project, or move them to Trash. Filtering clears the selection. If one saved task has changed elsewhere, the whole action stops so you can refresh. Bulk deletion has Undo, and Trash supports restoring several tasks together.</p><p>Deleted tasks stay in <strong>Trash</strong> until you restore them, even after reopening your saved workspace. Restoring a task keeps its original project, checklist, dates, and repeat settings.</p><p>Break bigger tasks into <strong>subtasks</strong>, set a <strong>daily, weekly, or monthly repeat</strong>, and choose a reminder inside the task editor. Completing a repeating task schedules its next occurrence and resets its checklist.</p><p>Use <strong>Export</strong> to download your whole workspace, including archived projects and Trash. Choose <strong>Import</strong> to review and add missing records from a Daymark backup. Existing records keep their current details; importing the same backup again skips records already present. New projects with a name already in use get an “imported” suffix. Import supports version 2 backups up to 2 MB, 500 tasks including Trash, and 100 projects.</p><p>The <strong>Calendar</strong> view places tasks on their due dates. Open the bell to see reminders or enable browser alerts while Daymark is open.</p><p className="help-privacy"><ShieldCheck size={18} />{preview ? "This is an interactive preview. Sign in to save your own projects and tasks." : "Your workspace is saved to your private account. Export includes projects, active tasks, and Trash in a downloadable JSON file."}</p><button className="button primary" onClick={() => setHelp(false)}>Got it</button></div></Modal>}
    {clearSamples && <Modal title="A fresh canvas?" onClose={() => setClearSamples(false)} locked={!!busy}><div className="help-content"><p>This will move all sample tasks to Trash, including any sample tasks you edited. You can restore them there later. Your projects and tasks you created yourself will stay.</p><div className="confirm-actions"><button className="button secondary" disabled={!!busy} onClick={() => setClearSamples(false)}>Keep samples</button><button className="button primary" disabled={!!busy} onClick={() => void manageSamples(true)}>{busy ? "Clearing…" : "Clear sample tasks"}</button></div></div></Modal>}
    {toast && <div className={`toast ${toast.error ? "toast-error" : ""}`} role={toast.error ? "alert" : "status"}><span className="toast-icon">{toast.error ? <CircleHelp size={18} /> : <CheckCircle2 size={18} />}</span><span>{toast.message}</span>{toast.undo && <button className="undo-button" disabled={!!busy || loading} onClick={() => void undoDelete(toast.undo!)}>Undo</button>}{toast.undoMany && <button className="undo-button" aria-label={`Undo deletion of ${toast.undoMany.length} tasks`} disabled={!!busy || loading} onClick={() => void applyBulk({ type: "restore" }, toast.undoMany!)}>Undo</button>}{toast.refresh && <button className="undo-button" disabled={!!busy || loading} onClick={() => { setToast(null); void refresh(); }}>Refresh workspace</button>}<button className="toast-close" aria-label="Dismiss notification" onClick={() => setToast(null)}><X size={16} /></button></div>}
  </div>;
}
