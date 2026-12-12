import { z } from "zod";

// Task due date validation and 7-day urgency window classification (Decision 0072).

export const TASK_DUE_SOON_DAYS = 7;

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Validates a calendar date in `YYYY-MM-DD` format, rejecting impossible calendar dates like `2026-02-29`. */
export function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export const taskDueDateSchema: z.ZodString = z
  .string()
  .regex(ISO_DATE_PATTERN, "Due date must use YYYY-MM-DD format.")
  .refine(isValidIsoDate, "Due date must be a valid calendar date.");

export type TaskDueDateUrgency = "none" | "overdue" | "due_soon" | "later";

/** Formats an epoch millisecond timestamp as a UTC `YYYY-MM-DD` string. */
export function formatUtcIsoDate(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Computes the UTC `YYYY-MM-DD` bounds for `[today, today + TASK_DUE_SOON_DAYS]` once for bulk queries. */
export function computeDueDateWindow(now: number = Date.now()): {
  readonly todayIso: string;
  readonly soonEndIso: string;
} {
  const todayIso = formatUtcIsoDate(now);
  const soonEndIso = formatUtcIsoDate(now + TASK_DUE_SOON_DAYS * MS_PER_DAY);
  return { todayIso, soonEndIso };
}

/** Classifies a due date against `now` (overdue, within 7 days, later, or none). */
export function classifyTaskDueDate(
  dueDate: string | null,
  now: number = Date.now(),
): TaskDueDateUrgency {
  if (dueDate === null) return "none";
  const { todayIso, soonEndIso } = computeDueDateWindow(now);
  if (dueDate < todayIso) return "overdue";
  if (dueDate <= soonEndIso) return "due_soon";
  return "later";
}

/** Due dates are shown in Task list rows only when overdue or within 7 days (Decision 0072). */
export function shouldShowDueDateInRow(dueDate: string | null, now: number = Date.now()): boolean {
  const urgency = classifyTaskDueDate(dueDate, now);
  return urgency === "overdue" || urgency === "due_soon";
}
