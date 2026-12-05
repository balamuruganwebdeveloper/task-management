"use client";
import { Bell, BellRing, Check, Clock3, Settings2 } from "lucide-react";
import type { Task } from "./task-model";

export default function ReminderCenter({ tasks, now, alertsEnabled, busy, onEnable, onEdit, onDismiss }: { tasks: Task[]; now: number; alertsEnabled: boolean; busy: boolean; onEnable: () => void; onEdit: (task: Task) => void; onDismiss: (task: Task) => void }) {
  const scheduled = tasks.filter(t => t.status !== "done" && t.reminderAt && !t.reminderDismissedAt).sort((a, b) => a.reminderAt!.localeCompare(b.reminderAt!));
  const due = scheduled.filter(t => new Date(t.reminderAt!).getTime() <= now);
  const future = scheduled.filter(t => new Date(t.reminderAt!).getTime() > now);
  return <div className="reminder-center"><div className="alert-preference"><span className="reminder-setting-icon"><BellRing size={23} /></span><div><strong>{alertsEnabled ? "Browser alerts are on" : "A little nudge, when you need it"}</strong><p>In-app reminders stay here until you dismiss or complete the task. Browser alerts need Daymark to be open.</p><button className="text-button" onClick={onEnable}>{alertsEnabled ? "Turn off browser alerts" : "Enable browser alerts"}</button></div></div>
    {scheduled.length === 0 ? <div className="reminder-empty"><Bell size={28} /><h3>Nothing to remember right now.</h3><p>Set “Remind me” inside a task to schedule a nudge.</p></div> : <>
      {[{ label: "Needs your attention", list: due, isDue: true }, { label: "Coming up", list: future, isDue: false }].filter(group => group.list.length).map(group => <section key={group.label} className="reminder-group"><h3>{group.label}<span>{group.list.length}</span></h3>{group.list.map(task => <div key={task.id} className={`reminder-row ${group.isDue ? "reminder-due" : ""}`}><span className="reminder-row-icon">{group.isDue ? <BellRing size={17} /> : <Clock3 size={17} />}</span><div><button className="reminder-task-title" disabled={busy} onClick={() => onEdit(task)}>{task.title}</button><p>{new Date(task.reminderAt!).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p></div>{group.isDue ? <button disabled={busy} className="icon-button" aria-label={`Dismiss reminder for ${task.title}`} onClick={() => onDismiss(task)}><Check size={17} /></button> : <button disabled={busy} className="icon-button" aria-label={`Edit reminder for ${task.title}`} onClick={() => onEdit(task)}><Settings2 size={16} /></button>}</div>)}</section>)}
    </>}
    <p className="reminder-footnote">Repeating reminders keep their time offset from the due date. Local times can shift when daylight saving changes.</p>
  </div>;
}
