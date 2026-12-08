// Date divider copy: pure function computing Today / Yesterday relative to `now`, or en-US local date.
// When `withDay` is false, formats only 24-hour time.
const MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric" });
const FULL_DATE = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "long",
  day: "numeric",
});
const HOUR_MINUTE = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function startOfDay(time: number): number {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function dateDividerLabel({
  iso,
  withDay,
  now,
}: {
  readonly iso: string;
  readonly withDay: boolean;
  readonly now: number;
}): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  if (!withDay) return HOUR_MINUTE.format(date);
  const day = startOfDay(date.getTime());
  const today = startOfDay(now);
  const oneDay = 86_400_000;
  if (day === today) return "Today";
  if (day === today - oneDay) return "Yesterday";
  return date.getFullYear() === new Date(now).getFullYear()
    ? MONTH_DAY.format(date)
    : FULL_DATE.format(date);
}
