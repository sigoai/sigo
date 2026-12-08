import type { ScheduleTrigger } from "../contract.ts";

export interface ParsedCron {
  readonly minutes: ReadonlySet<number>;
  readonly hours: ReadonlySet<number>;
  readonly daysOfMonth: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  readonly daysOfWeek: ReadonlySet<number>;
  readonly domWildcard: boolean;
  readonly dowWildcard: boolean;
}

function parseFieldPart(
  part: string,
  min: number,
  max: number,
  normalizeSevenToZero: boolean,
): number[] | null {
  const stepParts = part.split("/");
  if (stepParts.length > 2) return null;
  const rangeExpr = stepParts[0];
  if (!rangeExpr) return null;
  const step = stepParts[1] !== undefined ? Number(stepParts[1]) : 1;
  if (!Number.isInteger(step) || step <= 0) return null;

  let start = min;
  let end = max;
  if (rangeExpr === "*") {
    start = min;
    end = max;
  } else if (rangeExpr.includes("-")) {
    const bounds = rangeExpr.split("-");
    if (bounds.length !== 2) return null;
    start = Number(bounds[0]);
    end = Number(bounds[1]);
    if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
    if (normalizeSevenToZero && start === 7) start = 0;
    if (normalizeSevenToZero && end === 7) end = 0;
    if (start < min || end > max || start > end) return null;
  } else {
    let single = Number(rangeExpr);
    if (!Number.isInteger(single)) return null;
    if (normalizeSevenToZero && single === 7) single = 0;
    if (single < min || single > max) return null;
    start = single;
    end = stepParts.length === 2 ? max : single;
  }

  const values: number[] = [];
  for (let v = start; v <= end; v += step) {
    values.push(normalizeSevenToZero && v === 7 ? 0 : v);
  }
  return values;
}

function parseField(
  expr: string,
  min: number,
  max: number,
  normalizeSevenToZero = false,
): Set<number> | null {
  const trimmed = expr.trim();
  if (!trimmed) return null;
  const result = new Set<number>();
  for (const part of trimmed.split(",")) {
    const parsed = parseFieldPart(part.trim(), min, max, normalizeSevenToZero);
    if (!parsed || parsed.length === 0) return null;
    for (const value of parsed) result.add(value);
  }
  return result.size > 0 ? result : null;
}

/**
 * Parse a standard 5-field cron expression (`minute hour day-of-month month day-of-week`).
 * Returns `null` for malformed expressions.
 */
export function parseCronExpression(expression: string): ParsedCron | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minExpr, hourExpr, domExpr, monthExpr, dowExpr] = fields;
  if (!minExpr || !hourExpr || !domExpr || !monthExpr || !dowExpr) return null;

  const minutes = parseField(minExpr, 0, 59);
  const hours = parseField(hourExpr, 0, 23);
  const daysOfMonth = parseField(domExpr, 1, 31);
  const months = parseField(monthExpr, 1, 12);
  const daysOfWeek = parseField(dowExpr, 0, 7, true);
  if (!minutes || !hours || !daysOfMonth || !months || !daysOfWeek) return null;

  return {
    minutes,
    hours,
    daysOfMonth,
    months,
    daysOfWeek,
    domWildcard: domExpr === "*",
    dowWildcard: dowExpr === "*",
  };
}

/** Validate a `ScheduleTrigger` (both interval bounds and 5-field cron syntax). */
export function validateScheduleTrigger(trigger: ScheduleTrigger): string | null {
  if (trigger.scheduleKind === "interval") {
    if (
      trigger.intervalMs === undefined ||
      !Number.isInteger(trigger.intervalMs) ||
      trigger.intervalMs < 1_000
    ) {
      return "Interval schedules require intervalMs >= 1000.";
    }
    return null;
  }
  if (!trigger.cron || !parseCronExpression(trigger.cron)) {
    return "Cron schedule must be a valid 5-field cron expression (minute hour dom month dow).";
  }
  return null;
}

function matchesDay(parsed: ParsedCron, dom: number, dow: number): boolean {
  const domMatch = parsed.daysOfMonth.has(dom);
  const dowMatch = parsed.daysOfWeek.has(dow);
  if (parsed.domWildcard && parsed.dowWildcard) return true;
  if (parsed.domWildcard) return dowMatch;
  if (parsed.dowWildcard) return domMatch;
  // Standard Vixie cron semantics: when both dom and dow are restricted, either may match.
  return domMatch || dowMatch;
}

/**
 * Compute the next UTC epoch millisecond strictly after `afterMs` when `trigger` should fire.
 * Returns `null` if a cron expression has no matching calendar date within 4 years.
 */
export function computeNextScheduleAt(trigger: ScheduleTrigger, afterMs: number): number | null {
  if (trigger.scheduleKind === "interval") {
    const interval = trigger.intervalMs ?? 60_000;
    return afterMs + interval;
  }
  if (!trigger.cron) return null;
  const parsed = parseCronExpression(trigger.cron);
  if (!parsed) return null;

  // Start at the next whole UTC minute strictly after `afterMs`.
  const startMinuteMs = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const cursor = new Date(startMinuteMs);
  const maxYear = cursor.getUTCFullYear() + 4;

  while (cursor.getUTCFullYear() <= maxYear) {
    const month = cursor.getUTCMonth() + 1;
    if (!parsed.months.has(month)) {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const dom = cursor.getUTCDate();
    const dow = cursor.getUTCDay();
    if (!matchesDay(parsed, dom, dow)) {
      cursor.setUTCDate(dom + 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const hour = cursor.getUTCHours();
    if (!parsed.hours.has(hour)) {
      cursor.setUTCHours(hour + 1, 0, 0, 0);
      continue;
    }

    const minute = cursor.getUTCMinutes();
    if (!parsed.minutes.has(minute)) {
      cursor.setUTCMinutes(minute + 1, 0, 0);
      continue;
    }

    return cursor.getTime();
  }

  return null;
}

/**
 * Compute a deterministic stagger offset in milliseconds for a Routine's polling tick
 * so Condition routines do not all execute in lockstep on the same millisecond.
 */
export function computeStaggerOffsetMs(routineId: string, pollIntervalMs: number): number {
  let hash = 2166136261;
  for (let i = 0; i < routineId.length; i += 1) {
    hash ^= routineId.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const maxWindow = Math.min(Math.floor(pollIntervalMs * 0.25), 15_000);
  if (maxWindow <= 0) return 0;
  return hash % maxWindow;
}
