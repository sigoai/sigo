import { formatTriggerSummary, type RoutineTrigger } from "../contract.ts";

/** Schedule presets the routine form offers in the viewer's local time (decision 0137). */
export const SCHEDULE_PRESETS = ["daily", "weekdays", "monday"] as const;
export type SchedulePreset = (typeof SCHEDULE_PRESETS)[number];

const PRESET_DAYS: Readonly<Record<SchedulePreset, readonly number[]>> = {
  daily: [0, 1, 2, 3, 4, 5, 6],
  weekdays: [1, 2, 3, 4, 5],
  monday: [1],
};

const MINUTES_PER_DAY = 1440;

/** Minutes the viewer's clock is ahead of UTC (UTC+8 is 480). */
export function localOffsetMinutes(at: Date = new Date()): number {
  return -at.getTimezoneOffset();
}

function parseTime(time: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function formatTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Moves a minute-of-day across midnight, returning the wrapped minute and the day shift (-1, 0, 1). */
function wrapDay(minutes: number): { readonly minutes: number; readonly dayShift: number } {
  if (minutes < 0) return { minutes: minutes + MINUTES_PER_DAY, dayShift: -1 };
  if (minutes >= MINUTES_PER_DAY) return { minutes: minutes - MINUTES_PER_DAY, dayShift: 1 };
  return { minutes, dayShift: 0 };
}

function shiftDays(days: readonly number[], shift: number): number[] {
  return [...new Set(days.map((day) => (day + shift + 7) % 7))].toSorted((a, b) => a - b);
}

/** `1-5`, `0,3`: consecutive runs of sorted weekdays become ranges. */
function formatDays(days: readonly number[]): string {
  const parts: string[] = [];
  let start = days[0];
  for (let index = 0; index < days.length; index += 1) {
    const day = days[index];
    const next = days[index + 1];
    if (day === undefined || start === undefined) break;
    if (next === day + 1) continue;
    parts.push(start === day ? String(day) : `${start}-${day}`);
    start = next;
  }
  return parts.join(",");
}

/** Parses a cron day-of-week field of numbers and ranges (`7` is Sunday); `null` for anything else. */
function parseDays(field: string): number[] | null {
  if (field === "*") return [...PRESET_DAYS.daily];
  const days: number[] = [];
  for (const part of field.split(",")) {
    const match = /^(\d)(?:-(\d))?$/.exec(part);
    if (!match) return null;
    const from = Number(match[1]);
    const to = match[2] === undefined ? from : Number(match[2]);
    if (from > 7 || to > 7 || to < from) return null;
    for (let day = from; day <= to; day += 1) days.push(day % 7);
  }
  return shiftDays(days, 0);
}

function sameDays(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((day, index) => day === b[index]);
}

/**
 * The UTC cron for a local preset at `time` (`HH:MM`): the scheduler evaluates cron in UTC only
 * (crates/sigo-routines/src/schedule.rs), so the form converts before saving.
 * shortcut: the offset is fixed at save time, so DST moves the local run time by an hour;
 * upgrade by honouring `trigger.timezone` in computeNextScheduleAt.
 */
export function presetToUtcCron(
  preset: SchedulePreset,
  time: string,
  offsetMinutes: number,
): string | null {
  const local = parseTime(time);
  if (local === null) return null;
  const utc = wrapDay(local - offsetMinutes);
  const days = preset === "daily" ? "*" : formatDays(shiftDays(PRESET_DAYS[preset], utc.dayShift));
  return `${utc.minutes % 60} ${Math.floor(utc.minutes / 60)} * * ${days}`;
}

/** The local preset and `HH:MM` a UTC cron stands for, or `null` when it is not one of the presets. */
export function utcCronToPreset(
  cron: string,
  offsetMinutes: number,
): { readonly preset: SchedulePreset; readonly time: string } | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minuteField, hourField, dayOfMonth, month, dayOfWeek] = fields;
  if (dayOfMonth !== "*" || month !== "*" || dayOfWeek === undefined) return null;
  if (!/^\d{1,2}$/.test(minuteField ?? "") || !/^\d{1,2}$/.test(hourField ?? "")) return null;
  const minute = Number(minuteField);
  const hour = Number(hourField);
  if (minute > 59 || hour > 23) return null;
  const utcDays = parseDays(dayOfWeek);
  if (!utcDays) return null;
  const local = wrapDay(hour * 60 + minute + offsetMinutes);
  const days = shiftDays(utcDays, local.dayShift);
  const preset = SCHEDULE_PRESETS.find((candidate) => sameDays(PRESET_DAYS[candidate], days));
  return preset ? { preset, time: formatTime(local.minutes) } : null;
}

const PRESET_LABELS: Readonly<Record<SchedulePreset, string>> = {
  daily: "Every day",
  weekdays: "Weekdays",
  monday: "Mondays",
};

/** `Weekdays at 09:00`, the row label of a preset schedule. */
export function formatPresetLabel(preset: SchedulePreset, time: string): string {
  return `${PRESET_LABELS[preset]} at ${time}`;
}

/** `UTC+8`, `UTC-5`, `UTC+5:30`. */
export function formatUtcOffset(offsetMinutes: number): string {
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  const minutes = abs % 60;
  return `UTC${sign}${Math.floor(abs / 60)}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}`;
}

/** The help line under Repeat: `Mon\u2013Fri at 09:00, your time (UTC+8)`. */
export function formatPresetHelp(
  preset: SchedulePreset,
  time: string,
  offsetMinutes: number,
): string {
  const when = { daily: "Every day", weekdays: "Mon\u2013Fri", monday: "Mondays" }[preset];
  return `${when} at ${time}, your time (${formatUtcOffset(offsetMinutes)})`;
}

/** A routine trigger as its row shows it: presets in local time, everything else as the contract summary. */
export function formatRoutineTrigger(
  trigger: RoutineTrigger,
  offsetMinutes: number = localOffsetMinutes(),
): string {
  if (trigger.kind === "schedule" && trigger.scheduleKind === "cron" && trigger.cron) {
    const preset = utcCronToPreset(trigger.cron, offsetMinutes);
    if (preset) return formatPresetLabel(preset.preset, preset.time);
  }
  return formatTriggerSummary(trigger);
}
