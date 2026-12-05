"use client";

import { useId, useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import { Archive, ArchiveRestore, CalendarDays, Check, Clock3, Folder, FolderPlus, LoaderCircle, Pencil, Plus, ShieldCheck } from "lucide-react";
import { dateLabel, localDate, type Task } from "./task-model";
import type { Project, ProjectDraft } from "./project-model";
import "./project-views.css";

export type ProjectsViewProps = {
  projects: Project[];
  tasks: Task[];
  today: string;
  busy: boolean;
  onOpen: (project: Project) => void;
  onCreate: () => void;
  onEdit: (project: Project) => void;
  onArchive: (project: Project) => void;
};

export type ProjectFormProps = {
  project: Project | null;
  saving: boolean;
  error: string;
  onSave: (draft: ProjectDraft) => void;
  onClose: () => void;
};

type ProjectStats = { total: number; complete: number; inProgress: number; overdue: number };
const PROJECT_COLORS: { value: ProjectDraft["color"]; label: string }[] = [
  { value: "violet", label: "Violet" },
  { value: "coral", label: "Coral" },
  { value: "blue", label: "Blue" },
  { value: "green", label: "Green" },
  { value: "amber", label: "Amber" },
];

export function ProjectsView({ projects, tasks, today, busy, onOpen, onCreate, onEdit, onArchive }: ProjectsViewProps) {
  const [tab, setTab] = useState<"active" | "archived">("active");
  const tabId = useId();
  const calendarToday = today || localDate();
  const activeCount = projects.filter(project => !project.archivedAt).length;
  const archivedCount = projects.length - activeCount;
  const visible = projects.filter(project => tab === "archived" ? Boolean(project.archivedAt) : !project.archivedAt);

  const statsByProject = useMemo(() => {
    const result = new Map<string, ProjectStats>();
    for (const task of tasks) {
      if (task.deletedAt || !task.projectId) continue;
      const stats = result.get(task.projectId) || { total: 0, complete: 0, inProgress: 0, overdue: 0 };
      stats.total += 1;
      if (task.status === "done") stats.complete += 1;
      if (task.status === "in_progress") stats.inProgress += 1;
      if (task.status !== "done" && task.dueDate && task.dueDate < calendarToday) stats.overdue += 1;
      result.set(task.projectId, stats);
    }
    return result;
  }, [tasks, calendarToday]);

  function moveTab(event: KeyboardEvent<HTMLButtonElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? "active" : event.key === "End" ? "archived" : tab === "active" ? "archived" : "active";
    setTab(next);
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button[role=tab]");
    buttons?.[next === "active" ? 0 : 1]?.focus();
  }

  return <section className="projects-view" aria-label="Projects">
    <header className="project-overview-toolbar">
      <div className="project-overview-tabs" role="tablist" aria-label="Project status">
        <button type="button" role="tab" id={`${tabId}-active`} aria-selected={tab === "active"} aria-controls={`${tabId}-panel`} tabIndex={tab === "active" ? 0 : -1} onKeyDown={moveTab} onClick={() => setTab("active")}>Active<span>{activeCount}</span></button>
        <button type="button" role="tab" id={`${tabId}-archived`} aria-selected={tab === "archived"} aria-controls={`${tabId}-panel`} tabIndex={tab === "archived" ? 0 : -1} onKeyDown={moveTab} onClick={() => setTab("archived")}><Archive size={15} />Archived<span>{archivedCount}</span></button>
      </div>
      <button type="button" className="button primary" disabled={busy} onClick={onCreate}><Plus size={18} />New project</button>
    </header>
    <p className="project-archive-note"><Archive size={15} /><span>Archived projects and their tasks stay saved and are hidden from your main task views. Restore a project whenever you need it.</span></p>

    <div role="tabpanel" id={`${tabId}-panel`} aria-labelledby={`${tabId}-${tab}`} className="project-overview-panel">
      {visible.length ? <div className="project-overview-grid">{visible.map(project => {
        const stats = statsByProject.get(project.id) || { total: 0, complete: 0, inProgress: 0, overdue: 0 };
        const progress = stats.total ? Math.round(stats.complete / stats.total * 100) : 0;
        const targetPassed = Boolean(project.targetDate && project.targetDate < calendarToday && (!stats.total || stats.complete < stats.total));
        return <article key={project.id} className={`project-overview-card project-color-${project.color}${project.archivedAt ? " project-card-archived" : ""}`}>
          <header className="project-card-heading"><span className="project-folder-mark"><Folder size={22} strokeWidth={1.7} /></span><div><h3><button type="button" disabled={busy} onClick={() => onOpen(project)} aria-label={`Open project ${project.name}`}>{project.name}</button></h3>{project.archivedAt && <span className="project-archived-badge">Archived</span>}</div><button type="button" className="icon-button project-edit-button" aria-label={`Edit project ${project.name}`} disabled={busy} onClick={() => onEdit(project)}><Pencil size={16} /></button></header>
          <p className={`project-card-description${!project.description ? " project-description-empty" : ""}`}>{project.description || "Add a few words to keep the goal in view."}</p>
          <div className={`project-target${targetPassed ? " project-target-passed" : ""}`}><CalendarDays size={16} /><span><span>Project target</span><strong>{project.targetDate ? dateLabel(project.targetDate, calendarToday) : "Not set"}</strong>{targetPassed && <span className="project-target-indicator">Past target</span>}</span></div>
          <div className="project-progress-header"><span>{stats.total ? <><strong>{stats.complete}</strong> of {stats.total} tasks complete</> : "No tasks yet"}</span><strong>{progress}%</strong></div>
          <div className="project-progress-track" role="progressbar" aria-label={`${project.name} task completion`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-valuetext={`${stats.complete} of ${stats.total} tasks complete`}><span style={{ width: `${progress}%` }} /></div>
          <div className="project-task-summary"><span><Clock3 size={14} />{stats.inProgress} in progress</span><span className={stats.overdue ? "project-overdue-count" : ""}>{stats.overdue} overdue {stats.overdue === 1 ? "task" : "tasks"}</span></div>
          <footer className="project-card-actions"><button type="button" className="project-open-button" disabled={busy} onClick={() => onOpen(project)}>Open project</button><button type="button" className="project-archive-button" disabled={busy} aria-label={`${project.archivedAt ? "Restore" : "Archive"} project ${project.name}`} onClick={() => onArchive(project)}>{project.archivedAt ? <ArchiveRestore size={15} /> : <Archive size={15} />}{project.archivedAt ? "Restore" : "Archive"}</button></footer>
        </article>;
      })}</div> : <div className="project-overview-empty"><span className="project-empty-icon">{tab === "archived" ? <Archive size={29} strokeWidth={1.5} /> : <FolderPlus size={30} strokeWidth={1.5} />}</span><h3>{tab === "archived" ? "Nothing tucked away yet." : "Give your plans a place."}</h3><p>{tab === "archived" ? "Archive finished or paused projects to make room for what’s next. You can bring them back anytime." : "Group related tasks into a project. Start with a name, then give the next steps a little structure."}</p>{tab === "active" ? <button type="button" className="button primary" disabled={busy} onClick={onCreate}><Plus size={17} />Create a project</button> : <button type="button" className="button secondary" onClick={() => setTab("active")}>See active projects</button>}{tab === "active" && archivedCount > 0 && <button type="button" className="text-button project-see-archived" onClick={() => setTab("archived")}>Or restore an archived project</button>}</div>}
    </div>
  </section>;
}

export function ProjectForm({ project, saving, error, onSave, onClose }: ProjectFormProps) {
  const fieldId = useId();
  const [validation, setValidation] = useState("");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get("name") || "").trim();
    const description = String(data.get("description") || "").trim();
    const color = String(data.get("color") || "green") as ProjectDraft["color"];
    const targetDate = String(data.get("targetDate") || "") || null;
    if (!name) { setValidation("Give your project a name."); (form.elements.namedItem("name") as HTMLInputElement | null)?.focus(); return; }
    if (name.length > 48) { setValidation("Keep the project name to 48 characters or fewer."); return; }
    if (description.length > 1000) { setValidation("Keep the description to 1,000 characters or fewer."); return; }
    if (!PROJECT_COLORS.some(option => option.value === color)) { setValidation("Choose a project color."); return; }
    if (!form.checkValidity()) { form.reportValidity(); return; }
    setValidation("");
    onSave({ name, description, color, targetDate });
  }

  return <form className="project-form" key={project?.id || "new-project"} onSubmit={submit}>
    <fieldset className="project-form-fields" disabled={saving} aria-label="Project details">
      <label className="field">Project name <span className="required">*</span><input autoFocus name="name" required maxLength={48} placeholder="What are you working toward?" defaultValue={project?.name || ""} aria-describedby={`${fieldId}-name-help`} /></label>
      <p className="project-field-hint" id={`${fieldId}-name-help`}>A short name makes your project easy to find.</p>
      <label className="field">Description <span className="optional">Optional</span><textarea name="description" rows={3} maxLength={1000} defaultValue={project?.description || ""} placeholder="The goal, a little context, or what success looks like…" /></label>
      <fieldset className="project-color-field"><legend>Project color</legend><div className="project-color-options">{PROJECT_COLORS.map(option => <label key={option.value} className={`project-color-option project-color-${option.value}`}><input type="radio" name="color" value={option.value} defaultChecked={(project?.color || "green") === option.value} required /><span className="project-color-swatch"><Check size={17} strokeWidth={2.5} /></span><span>{option.label}</span></label>)}</div></fieldset>
      <label className="field">Project target date <span className="optional">Optional</span><input type="date" name="targetDate" min="1900-01-01" max="9999-12-31" defaultValue={project?.targetDate || ""} aria-describedby={`${fieldId}-target-help`} /></label>
      <p className="project-field-hint project-target-help" id={`${fieldId}-target-help`}>A project target is a planning milestone. Set individual task due dates inside each task.</p>
      {project?.archivedAt && <p className="project-edit-archived-note"><Archive size={15} />This project is archived. You can edit its details here and restore it from Projects.</p>}
    </fieldset>
    {(error || validation) && <p className="form-error" role="alert">{error || validation}</p>}
    <footer className="dialog-footer project-form-footer"><span className="form-note"><ShieldCheck size={15} />Your own workspace</span><div><button type="button" className="button secondary" disabled={saving} onClick={onClose}>Cancel</button><button type="submit" className="button primary" disabled={saving}>{saving ? <LoaderCircle size={17} className="spin" /> : <Check size={17} />}{saving ? "Saving…" : project ? "Save changes" : "Create project"}</button></div></footer>
  </form>;
}
