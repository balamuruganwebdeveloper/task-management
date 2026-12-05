export type Recurrence = "none" | "daily" | "weekly" | "monthly";

type CalendarDate = { year: number; month: number; day: number };

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function parseCalendarDate(value: string, label: string): CalendarDate {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${label} must use YYYY-MM-DD format.`);
  }
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new Error(`${label} must be a valid calendar date between years 0001 and 9999.`);
  }
  return { year, month, day };
}

/** Calendar-only recurrence; monthly callers should retain the original anchor day. */
export function nextOccurrenceDate(date: string, recurrence: Recurrence, anchorDay?: number | null): string | null {
  let { year, month, day } = parseCalendarDate(date, "Due date");
  if (!["none", "daily", "weekly", "monthly"].includes(recurrence)) {
    throw new Error("Recurrence must be none, daily, weekly, or monthly.");
  }
  if (anchorDay != null && (!Number.isInteger(anchorDay) || anchorDay < 1 || anchorDay > 31)) {
    throw new Error("The monthly anchor day must be a whole number from 1 to 31.");
  }
  if (recurrence === "none") return null;

  if (recurrence === "monthly") {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
    if (year > 9999) return null;
    day = Math.min(anchorDay ?? day, daysInMonth(year, month));
  } else {
    day += recurrence === "daily" ? 1 : 7;
    if (day > daysInMonth(year, month)) {
      day -= daysInMonth(year, month);
      month += 1;
      if (month > 12) { month = 1; year += 1; }
    }
    if (year > 9999) return null;
  }

  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function ordinalDate({ year, month, day }: CalendarDate): number {
  const previousYear = year - 1;
  let ordinal = 365 * previousYear + Math.floor(previousYear / 4) - Math.floor(previousYear / 100) + Math.floor(previousYear / 400) + day;
  for (let m = 1; m < month; m += 1) ordinal += daysInMonth(year, m);
  return ordinal;
}

/**
 * Moves an absolute reminder instant by the due dates' calendar-day difference.
 * Accepts an ISO timestamp with an explicit Z or numeric timezone offset and
 * returns UTC ISO format. Each calendar day adds exactly 24 hours: this keeps
 * the UTC time/offset from the due date, but local wall time can shift across
 * daylight-saving changes. It does not perform timezone-aware rescheduling.
 * Returns null when no reminder exists or the result leaves years 0001–9999.
 */
export function shiftedReminder(remindAt: string | null, oldDueDate: string, newDueDate: string): string | null {
  if (remindAt === null) return null;
  const oldDate = parseCalendarDate(oldDueDate, "Previous due date");
  const newDate = parseCalendarDate(newDueDate, "Next due date");
  const parts = typeof remindAt === "string" && /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-](\d{2}):(\d{2}))$/.exec(remindAt);
  if (!parts) throw new Error("Reminder must be an ISO date and time with an explicit timezone, such as 2026-12-05T09:00:00Z.");
  parseCalendarDate(parts[1], "Reminder date");
  if (Number(parts[2]) > 23 || Number(parts[3]) > 59 || Number(parts[4] ?? 0) > 59 || Number(parts[6] ?? 0) > 23 || Number(parts[7] ?? 0) > 59) {
    throw new Error("Reminder must have a valid time and timezone offset.");
  }
  const instant = Date.parse(remindAt);
  if (!Number.isFinite(instant)) throw new Error("Reminder must be a valid absolute date and time.");
  const shifted = new Date(instant + (ordinalDate(newDate) - ordinalDate(oldDate)) * 86_400_000);
  if (shifted.getUTCFullYear() < 1 || shifted.getUTCFullYear() > 9999) return null;
  return shifted.toISOString();
}
