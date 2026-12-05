"use client";
import { useState } from "react";
import { Bell, Check, ChevronDown, ListChecks, Plus, Repeat2, X } from "lucide-react";
import { localDate, type TaskDraft } from "./task-model";
import type { Recurrence } from "./recurrence";

function localDateTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return `${localDate(date)}T${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
export default function TaskExtras({ draft, onChange, today }: { draft: TaskDraft; onChange: (draft: TaskDraft) => void; today: string }) {
  const [nextSubtask, setNextSubtask] = useState("");
  const completed = draft.subtasks.filter(s => s.done).length;
  function addSubtask() {
    const title = nextSubtask.trim();
    if (!title || draft.subtasks.length >= 40) return;
    onChange({ ...draft, status: draft.status === "done" ? "todo" : draft.status, subtasks: [...draft.subtasks, { id: crypto.randomUUID(), title, done: false }] });
    setNextSubtask("");
  }
  return <div className="task-extras">
    <section className="checklist-editor" aria-label="Subtasks"><div className="extras-heading"><span><ListChecks size={17} />Break it down</span><span>{completed}/{draft.subtasks.length} complete</span></div>
      {draft.subtasks.length > 0 && <div className="checklist-items">{draft.subtasks.map((item, index) => <div className="checklist-row" key={item.id}>
        <label className="subtask-check"><input type="checkbox" aria-label={`Complete subtask ${item.title}`} checked={item.done} onChange={e => onChange({ ...draft, status: !e.target.checked && draft.status === "done" ? "todo" : draft.status, subtasks: draft.subtasks.map(s => s.id === item.id ? { ...s, done: e.target.checked } : s) })} /><span>{item.done && <Check size={12} strokeWidth={3} />}</span></label>
        <input className={item.done ? "subtask-done" : ""} aria-label={`Subtask ${index + 1}`} value={item.title} required maxLength={200} onChange={e => onChange({ ...draft, subtasks: draft.subtasks.map(s => s.id === item.id ? { ...s, title: e.target.value } : s) })} />
        <button type="button" className="icon-button" aria-label={`Remove subtask ${item.title}`} onClick={() => onChange({ ...draft, subtasks: draft.subtasks.filter(s => s.id !== item.id) })}><X size={15} /></button>
      </div>)}</div>}
      <div className="add-subtask"><input aria-label="New subtask" placeholder="One small step…" maxLength={200} value={nextSubtask} onChange={e => setNextSubtask(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addSubtask(); } }} /><button type="button" disabled={!nextSubtask.trim() || draft.subtasks.length >= 40} onClick={addSubtask}><Plus size={16} />Add</button></div>
    </section>
    <div className="form-grid"><label className="field"><span className="field-icon"><Repeat2 size={15} />Repeat</span><div className="select-wrap"><select value={draft.recurrence} onChange={e => onChange({ ...draft, recurrence: e.target.value as Recurrence, dueDate: e.target.value === "none" ? draft.dueDate : draft.dueDate || today })}><option value="none">Does not repeat</option><option value="daily">Every day</option><option value="weekly">Every week</option><option value="monthly">Every month</option></select><ChevronDown size={16} /></div></label>
      <label className="field"><span className="field-icon"><Bell size={15} />Remind me <span className="optional">Optional</span></span><input type="datetime-local" name="reminderLocal" min="1900-01-01T00:00" max="9999-12-31T23:59" defaultValue={localDateTime(draft.reminderAt)} onChange={e => { if (!e.target.value) { onChange({ ...draft, reminderAt: null }); return; } const d = new Date(e.target.value); if (Number.isFinite(d.getTime())) onChange({ ...draft, reminderAt: d.toISOString() }); }} /></label>
    </div>
    <div className="extras-notes">{draft.recurrence !== "none" && <p><Repeat2 size={14} />Completing this task creates its next scheduled occurrence with a fresh checklist.</p>}<p><Bell size={14} />Reminders appear in Daymark. Optional browser alerts work while the app is open. Times follow your device’s timezone.</p></div>
  </div>;
}
