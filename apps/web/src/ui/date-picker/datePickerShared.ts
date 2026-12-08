import { format, setMonth, type Locale } from "date-fns";
import type { KeyboardEvent } from "react";
import type { DateRange, Matcher } from "react-day-picker";

/** Shortcut range item; re-exported as-is from the public entrypoint. */
export interface ShortcutItem {
  label: string;
  value: DateRange;
}

export const YEAR_PAGE_SIZE = 18;

export const POPOVER_CONTENT_CLASS =
  "bg-surface-popover text-fg-on-popover border-line-overlay shadow-overlay z-(--z-overlay) border outline-hidden rounded-card max-w-[768px] origin-(--radix-popover-content-transform-origin) overflow-clip";

const FALLBACK_MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function buildMonthLabels(locale?: Locale): string[] {
  if (!locale) return FALLBACK_MONTH_LABELS;
  const reference = new Date(2024, 0, 1);
  return Array.from({ length: 12 }, (_, i) => format(setMonth(reference, i), "MMM", { locale }));
}

export function buildDisabledMatcher(minDate?: Date, maxDate?: Date): Matcher[] | undefined {
  const matchers: Matcher[] = [];
  if (minDate) matchers.push({ before: minDate });
  if (maxDate) matchers.push({ after: maxDate });
  return matchers.length > 0 ? matchers : undefined;
}

export const darkCalendarClassNames = {
  root: "w-fit bg-transparent",
  months: "relative flex flex-col gap-4 md:flex-row",
  month: "flex w-full flex-col gap-3",
  week: "flex w-full",
  nav: "hidden",
  month_caption: "hidden",
  weekdays: "flex",
  weekday:
    "flex-1 rounded-capsule text-body font-normal text-fg select-none size-10 flex items-center justify-center",
  day: "group/day relative size-10 p-0 text-center select-none",
  outside: "text-fg-muted aria-selected:text-fg-muted",
  disabled: "text-fg-muted opacity-50",
  today: "text-fg",
  range_start: "bg-fill-strong rounded-l-capsule last:rounded-r-capsule",
  range_middle: "bg-fill-strong first:rounded-l-capsule last:rounded-r-capsule",
  range_end: "bg-fill-strong rounded-r-capsule first:rounded-l-capsule",
};

export function formatTimeValue(date?: Date): string {
  const source = date ?? new Date();
  const hours = String(source.getHours()).padStart(2, "0");
  const minutes = String(source.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export function applyTimeToDate(date: Date, timeValue: string): Date {
  const [hoursString = "0", minutesString = "0"] = timeValue.split(":");
  const nextDate = new Date(date);
  nextDate.setHours(Number(hoursString), Number(minutesString), 0, 0);
  return nextDate;
}

export function handleKeyboardActivation(
  event: KeyboardEvent<HTMLElement>,
  onActivate: () => void,
) {
  if (event.key !== "Enter" && event.key !== " ") {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  onActivate();
}
