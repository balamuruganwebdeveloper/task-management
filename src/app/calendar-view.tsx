"use client";

import { useMemo, useState } from "react";
import { CalendarDays, Check, Leaf, Plus } from "lucide-react";
import { localDate, offsetDate, type Task } from "./task-model";
import "./calendar.css";

type CalendarViewProps = {
  tasks: Task[];
  today: string;
  onEdit: (task: Task) => void;
  onCreate: (date: string) => void;
  busy: boolean;
};

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const STATUS_LABELS = { todo: "To do", in_progress: "In progress", done: "Done" };
const PRIORITIES = { high: 0, medium: 1, low: 2 };

function dateObject(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}

function fullDateLabel(date: string): string {
  return dateObject(date).toLocaleDateString(undefined, {
    weekday: "long", month: "long", day: "numeric", year: "numeric",
  });
}

export default function CalendarView({ tasks, today, onEdit, onCreate, busy }: CalendarViewProps) {
  const currentDay = today || localDate();
  const [month, setMonth] = useState(() => `${currentDay.slice(0, 7)}-01`);
  const [selectedDay, setSelectedDay] = useState(currentDay);

  const tasksByDate = useMemo(() => {
    const dates = new Map<string, Task[]>();
    for (const task of tasks) {
      if (!task.dueDate) continue;
      const sameDate = dates.get(task.dueDate) || [];
      sameDate.push(task);
      dates.set(task.dueDate, sameDate);
    }
    for (const sameDate of dates.values()) {
      sameDate.sort((a, b) => Number(a.status === "done") - Number(b.status === "done") || PRIORITIES[a.priority] - PRIORITIES[b.priority] || a.title.localeCompare(b.title));
    }
    return dates;
  }, [tasks]);

  const days = useMemo(() => {
    const first = dateObject(month);
    const mondayOffset = (first.getDay() + 6) % 7;
    const start = offsetDate(month, -mondayOffset);
    return Array.from({ length: 42 }, (_, index) => offsetDate(start, index));
  }, [month]);

  const selectedTasks = tasksByDate.get(selectedDay) || [];
  const monthTaskCount = tasks.filter(task => task.dueDate?.startsWith(month.slice(0, 7))).length;
  const undatedCount = tasks.filter(task => !task.dueDate).length;
  const monthLabel = dateObject(month).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const selectedLabel = dateObject(selectedDay).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", ...(selectedDay.slice(0, 4) !== currentDay.slice(0, 4) ? { year: "numeric" as const } : {}) });

  function selectDate(date: string) {
    setSelectedDay(date);
    if (!date.startsWith(month.slice(0, 7))) setMonth(`${date.slice(0, 7)}-01`);
  }

  function moveMonth(direction: number) {
    const first = dateObject(month);
    const target = new Date(first.getFullYear(), first.getMonth() + direction, 1, 12);
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0, 12).getDate();
    const selectedNumber = Math.min(dateObject(selectedDay).getDate(), lastDay);
    setMonth(localDate(target));
    setSelectedDay(localDate(new Date(target.getFullYear(), target.getMonth(), selectedNumber, 12)));
  }

  return <section className="calendar-view" aria-label="Task calendar">
    <header className="calendar-toolbar">
      <div className="calendar-month-title"><span className="calendar-month-icon"><CalendarDays size={20} /></span><div><h3 aria-live="polite">{monthLabel}</h3><p>{monthTaskCount} {monthTaskCount === 1 ? "task" : "tasks"} on the calendar this month</p></div></div>
      <div className="calendar-navigation" aria-label="Choose a month">
        <button type="button" aria-label="Previous month" disabled={month <= "1900-01-01"} onClick={() => moveMonth(-1)}>Previous</button>
        <button type="button" className="calendar-today-button" onClick={() => { setSelectedDay(currentDay); setMonth(`${currentDay.slice(0, 7)}-01`); }}>Today</button>
        <button type="button" aria-label="Next month" disabled={month >= "9999-12-01"} onClick={() => moveMonth(1)}>Next</button>
      </div>
    </header>

    <div className="calendar-weekdays" aria-hidden="true">{WEEKDAYS.map(day => <span key={day}>{day}</span>)}</div>
    <div className="calendar-days" role="group" aria-label={`Dates in ${monthLabel}`}>
      {days.map(date => {
        const dayTasks = tasksByDate.get(date) || [];
        const isToday = date === currentDay;
        const isSelected = date === selectedDay;
        const isOutside = !date.startsWith(month.slice(0, 7));
        const isSupported = date.length === 10 && date >= "1900-01-01" && date <= "9999-12-31";
        return <button key={date} type="button" className={`calendar-day${isOutside ? " outside-month" : ""}${isToday ? " calendar-day-today" : ""}${isSelected ? " calendar-day-selected" : ""}`} aria-pressed={isSelected} disabled={!isSupported} aria-label={`${fullDateLabel(date)}. ${dayTasks.length} ${dayTasks.length === 1 ? "task" : "tasks"}.${isToday ? " Today." : ""}`} onClick={() => selectDate(date)}>
          <span className="calendar-day-top"><span className="calendar-day-number">{dateObject(date).getDate()}</span>{dayTasks.length > 0 && <span className="calendar-day-count">{dayTasks.length}</span>}</span>
          <span className="calendar-day-previews" aria-hidden="true">{dayTasks.slice(0, 2).map(task => <span key={task.id} className={`calendar-task-chip calendar-chip-${task.status}`}><span className={`calendar-status-dot calendar-dot-${task.status}`} />{task.title}</span>)}{dayTasks.length > 2 && <span className="calendar-more">+{dayTasks.length - 2} more</span>}</span>
          <span className="calendar-mobile-dots" aria-hidden="true">{dayTasks.slice(0, 3).map(task => <span key={task.id} className={`calendar-status-dot calendar-dot-${task.status}`} />)}</span>
        </button>;
      })}
    </div>

    <div className="calendar-legend"><span><span className="calendar-status-dot calendar-dot-todo" />To do</span><span><span className="calendar-status-dot calendar-dot-in_progress" />In progress</span><span><span className="calendar-status-dot calendar-dot-done" />Done</span></div>

    <section className="calendar-day-details" aria-labelledby="calendar-selected-day">
      <header className="calendar-detail-heading"><div aria-live="polite"><span className="calendar-detail-kicker">{selectedDay === currentDay ? "A LITTLE FOCUS FOR TODAY" : "MAKE ROOM FOR WHAT’S NEXT"}</span><h3 id="calendar-selected-day">{selectedLabel}<span>{selectedTasks.length}</span></h3></div><button type="button" className="calendar-add-task" disabled={busy} aria-label={`Add task for ${fullDateLabel(selectedDay)}`} onClick={() => onCreate(selectedDay)}><Plus size={17} />Add task</button></header>
      {selectedTasks.length ? <ul className="calendar-selected-tasks">{selectedTasks.map(task => <li key={task.id}><button type="button" className={`calendar-detail-task${task.status === "done" ? " calendar-detail-done" : ""}`} disabled={busy} onClick={() => onEdit(task)} aria-label={`Edit ${task.title}`}><span className={`calendar-detail-status calendar-detail-status-${task.status}`}>{task.status === "done" && <Check size={13} strokeWidth={2.5} />}</span><span className="calendar-detail-content"><strong>{task.title}</strong>{task.description && <span className="calendar-detail-description">{task.description}</span>}<span className="calendar-detail-meta"><span>{task.project}</span><span>{STATUS_LABELS[task.status]}</span></span></span><span className={`calendar-detail-priority calendar-priority-${task.priority}`}>{task.priority}</span></button></li>)}</ul> : <div className="calendar-day-empty"><Leaf size={23} /><div><h4>A little room to breathe.</h4><p>No matching tasks are due on this day. Add one when you’re ready.</p></div></div>}
    </section>
    {undatedCount > 0 && <p className="calendar-undated"><CalendarDays size={15} /><span>{undatedCount} {undatedCount === 1 ? "task has" : "tasks have"} no due date. Add a date in task details to place {undatedCount === 1 ? "it" : "them"} on your calendar.</span></p>}
  </section>;
}
