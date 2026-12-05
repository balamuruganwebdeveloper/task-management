"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Archive, CheckCircle2, ChevronDown, FileJson, FolderPlus, LoaderCircle, ShieldCheck, Sparkles, Trash2, Upload } from "lucide-react";
import { MAX_BACKUP_BYTES, MAX_BACKUP_PROJECTS, MAX_BACKUP_TASKS, parseWorkspaceBackup, type ImportPreview, type WorkspaceBackup } from "./backup-model";
import "./backup-import.css";

export type BackupImportProps = {
  preview: boolean;
  busy: boolean;
  onPreview: (backup: WorkspaceBackup) => Promise<ImportPreview>;
  onImport: (backup: WorkspaceBackup, previewToken: string) => Promise<void>;
  onClose: () => void;
};

type ReviewedBackup = { backup: WorkspaceBackup; result: ImportPreview; sourceName: string };

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function backupSizeError() {
  return "This backup is larger than 2 MB. Choose a smaller Daymark backup.";
}

export default function BackupImport({ preview, busy, onPreview, onImport, onClose }: BackupImportProps) {
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const operation = useRef(false);
  const requestId = useRef(0);
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState<"file" | "paste">("file");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pastedJson, setPastedJson] = useState("");
  const [sourceError, setSourceError] = useState("");
  const [requestError, setRequestError] = useState("");
  const [pending, setPending] = useState<"review" | "import" | null>(null);
  const [reviewed, setReviewed] = useState<ReviewedBackup | null>(null);
  const locked = busy || pending !== null;
  const hasSource = source === "file" ? Boolean(file) : Boolean(pastedJson.trim());
  const additions = reviewed ? reviewed.result.summary.projectsToAdd + reviewed.result.summary.tasksToAdd + reviewed.result.summary.trashToAdd : 0;
  const error = sourceError || requestError;

  useEffect(() => () => { requestId.current += 1; }, []);
  useEffect(() => { if (reviewed) reviewHeading.current?.focus(); }, [reviewed]);

  function invalidateReview() {
    requestId.current += 1;
    setReviewed(null);
    setSourceError("");
    setRequestError("");
  }

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    if (locked || operation.current) return;
    const next = event.target.files?.[0] || null;
    invalidateReview();
    setFile(next);
    setSource("file");
    setPastedJson("");
    if (next && next.size > MAX_BACKUP_BYTES) setSourceError(backupSizeError());
  }

  function changePastedJson(value: string) {
    if (locked || operation.current) return;
    invalidateReview();
    setSource("paste");
    setPastedJson(value);
    setFile(null);
    if (fileInput.current) fileInput.current.value = "";
    if (new TextEncoder().encode(value).byteLength > MAX_BACKUP_BYTES) setSourceError(backupSizeError());
  }

  function chooseAnother() {
    if (locked || operation.current) return;
    invalidateReview();
    setFile(null);
    setSource("file");
    setPastedJson("");
    setPasteOpen(false);
    if (fileInput.current) { fileInput.current.value = ""; fileInput.current.focus(); }
  }

  async function reviewBackup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || operation.current || !hasSource || sourceError) return;
    operation.current = true;
    const currentRequest = ++requestId.current;
    setPending("review");
    setReviewed(null);
    setSourceError("");
    setRequestError("");
    let validating = true;
    try {
      let raw = pastedJson;
      if (source === "file") {
        if (!file) throw new Error("Choose a Daymark backup file first.");
        if (file.size > MAX_BACKUP_BYTES) throw new Error(backupSizeError());
        try { raw = await file.text(); }
        catch { throw new Error("This file couldn’t be read. Choose it again, or paste the backup JSON below."); }
      }
      if (new TextEncoder().encode(raw).byteLength > MAX_BACKUP_BYTES) throw new Error(backupSizeError());
      if (!raw.trim()) throw new Error("This backup is empty. Choose a Daymark JSON export or paste its contents.");
      let value: unknown;
      try { value = JSON.parse(raw.replace(/^\uFEFF/, "")); }
      catch { throw new Error("This isn’t valid JSON. Choose an exported Daymark backup, or check that you pasted the complete file."); }
      const backup = parseWorkspaceBackup(value);
      if (currentRequest !== requestId.current) return;
      validating = false;
      const result = await onPreview(backup);
      if (currentRequest !== requestId.current) return;
      setReviewed({ backup, result, sourceName: source === "file" ? file!.name : "Pasted backup JSON" });
    } catch (caught) {
      if (currentRequest !== requestId.current) return;
      setReviewed(null);
      const message = errorMessage(caught, validating ? "This file couldn’t be validated. Choose a Daymark JSON backup and try again." : "The backup couldn’t be reviewed. Please try again.");
      if (validating) setSourceError(message);
      else setRequestError(message);
    } finally {
      if (currentRequest === requestId.current) { operation.current = false; setPending(null); }
    }
  }

  async function importBackup() {
    if (locked || operation.current || !reviewed || !reviewed.result.token || !additions) return;
    operation.current = true;
    const currentRequest = ++requestId.current;
    setPending("import");
    setRequestError("");
    try {
      await onImport(reviewed.backup, reviewed.result.token);
      if (currentRequest === requestId.current) setReviewed(null);
    } catch (caught) {
      if (currentRequest !== requestId.current) return;
      setReviewed(null);
      setRequestError(errorMessage(caught, "The backup couldn’t be imported. Review it again before trying once more."));
    } finally {
      if (currentRequest === requestId.current) { operation.current = false; setPending(null); }
    }
  }

  return <form className="backup-import" onSubmit={reviewBackup} aria-busy={locked}>
    <p className="backup-intro">Bring a Daymark backup into this workspace. Review the additions before importing; existing projects and tasks are never overwritten.</p>
    {preview && <p className="backup-demo-note"><Sparkles size={18} aria-hidden="true" /><span>This is an interactive demo. Imported changes reset when you refresh. Sign in to keep your workspace.</span></p>}

    <fieldset className="backup-source-fields" disabled={locked} aria-label="Choose a backup source">
      <label className="backup-file-label" htmlFor={`${id}-file`}>Choose a Daymark backup</label>
      <input ref={fileInput} id={`${id}-file`} className="backup-file-input" type="file" accept=".json,application/json" onChange={chooseFile} aria-describedby={`${id}-limits${source === "file" && sourceError ? ` ${id}-error` : ""}`} aria-invalid={source === "file" && Boolean(sourceError)} />
      <p className="backup-limit-note" id={`${id}-limits`}>JSON backups up to 2 MB · {MAX_BACKUP_TASKS} tasks, including Trash · {MAX_BACKUP_PROJECTS} projects. Use a Daymark export with backup version 2.</p>

      <button type="button" className="backup-paste-toggle" aria-expanded={pasteOpen} aria-controls={`${id}-paste`} onClick={() => { if (!locked && !operation.current) setPasteOpen(open => !open); }}><ChevronDown size={17} aria-hidden="true" />Paste backup JSON</button>
      <div className="backup-paste-panel" id={`${id}-paste`} hidden={!pasteOpen}>
        <label htmlFor={`${id}-json`}>Backup JSON</label>
        <textarea id={`${id}-json`} name="backupJson" rows={7} value={pastedJson} onChange={event => changePastedJson(event.target.value)} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder="Paste the complete contents of your Daymark JSON backup…" aria-describedby={`${id}-paste-help${source === "paste" && sourceError ? ` ${id}-error` : ""}`} aria-invalid={source === "paste" && Boolean(sourceError)} />
        <p id={`${id}-paste-help`}>Entering JSON replaces the selected file. Your backup is checked before the review is prepared.</p>
      </div>

      <div className="backup-source-actions"><button type="submit" className="backup-review-button" disabled={locked || !hasSource || Boolean(sourceError)}>{pending === "review" ? <LoaderCircle size={17} className="spin" aria-hidden="true" /> : <FileJson size={17} aria-hidden="true" />}{pending === "review" ? "Reviewing…" : "Review backup"}</button>{hasSource && <button type="button" className="backup-reset-button" onClick={chooseAnother}>Choose another backup</button>}</div>
    </fieldset>

    {error && <p className="backup-error" id={`${id}-error`} role="alert">{error}</p>}

    {reviewed && <section className="backup-review" aria-labelledby={`${id}-review-title`}>
      <header className="backup-review-heading"><span className="backup-file-mark"><FileJson size={21} aria-hidden="true" /></span><div><h3 id={`${id}-review-title`} tabIndex={-1} ref={reviewHeading}>Your backup, ready to review.</h3><p className="backup-source-name">{reviewed.sourceName}</p><p className="backup-export-date">Exported <time dateTime={reviewed.backup.exportedAt}>{new Date(reviewed.backup.exportedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time></p></div></header>

      <dl className="backup-counts"><div><dt><FolderPlus size={16} aria-hidden="true" />Projects to add</dt><dd>{reviewed.result.summary.projectsToAdd}</dd></div><div><dt><CheckCircle2 size={16} aria-hidden="true" />Tasks to add</dt><dd>{reviewed.result.summary.tasksToAdd}</dd></div><div><dt><Trash2 size={16} aria-hidden="true" />Trash to add</dt><dd>{reviewed.result.summary.trashToAdd}</dd></div></dl>
      <p className="backup-skipped">Keeping {reviewed.result.summary.projectsSkipped} existing {reviewed.result.summary.projectsSkipped === 1 ? "project" : "projects"} and {reviewed.result.summary.tasksSkipped} existing {reviewed.result.summary.tasksSkipped === 1 ? "task" : "tasks"} as they are.</p>
      {reviewed.result.summary.archivedTasksToAdd > 0 && <p className="backup-archived-count"><Archive size={17} aria-hidden="true" /><span>{reviewed.result.summary.archivedTasksToAdd} added {reviewed.result.summary.archivedTasksToAdd === 1 ? "task belongs to an archived project" : "tasks belong to archived projects"} and will stay hidden from main task views.</span></p>}

      {additions === 0 && <div className="backup-no-changes" role="status"><CheckCircle2 size={20} aria-hidden="true" /><div><h4>Nothing new to import.</h4><p>{reviewed.backup.projects.length + reviewed.backup.tasks.length + reviewed.backup.trash.length === 0 ? "This backup is empty. There are no projects or tasks to add." : "Everything in this backup is already in your workspace. No changes are needed."}</p></div></div>}

      {reviewed.result.projects.length > 0 && <section className="backup-project-review" aria-labelledby={`${id}-projects-title`}><h4 id={`${id}-projects-title`}>Projects in this backup</h4><ul tabIndex={0} aria-label="Project import details">{reviewed.result.projects.map((project, index) => <li key={`${index}-${project.name}`}><span className="backup-project-name">{project.name}{project.archived && <span className="backup-project-archived"><Archive size={13} aria-hidden="true" />Archived</span>}</span><span className={`backup-project-action ${project.action === "add" ? "will-add" : "will-keep"}`}>{project.action === "add" ? "Add project" : "Keep existing"}</span></li>)}</ul></section>}

      {reviewed.result.warnings.length > 0 && <section className="backup-warnings" aria-labelledby={`${id}-warnings-title`}><h4 id={`${id}-warnings-title`}>Before you import</h4><ul>{reviewed.result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></section>}
      <div className="backup-preservation"><p><ShieldCheck size={17} aria-hidden="true" /><span>Added tasks keep their dates, checklists, and repeat settings. Reminder times are preserved, so overdue reminders may appear right away.</span></p><p><Archive size={17} aria-hidden="true" /><span>Archived projects and their tasks stay hidden from main task views. Restore them from Projects → Archived when you need them.</span></p></div>
    </section>}

    <footer className="backup-footer"><p>{reviewed ? additions > 0 ? "Only the additions shown above will be imported." : "You can close this review or choose another backup." : "Review your backup to enable import."}</p><div><button type="button" className="button secondary" disabled={locked} onClick={() => { if (!locked && !operation.current) onClose(); }}>Cancel</button><button type="button" className="button primary" disabled={locked || !reviewed || !reviewed.result.token || !additions} onClick={() => void importBackup()}>{pending === "import" ? <LoaderCircle size={17} className="spin" aria-hidden="true" /> : <Upload size={17} aria-hidden="true" />}{pending === "import" ? "Importing…" : "Import backup"}</button></div></footer>
  </form>;
}
