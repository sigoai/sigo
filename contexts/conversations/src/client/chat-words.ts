import type { ChatLimits, ChatLimitWindow } from "@sigo/daemon-protocol";

// The only words about a Chat state that a device writes itself: they depend on its clock and time zone.

/** How long something has run: `4s`, `2m`, `1h 5m`. */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return minutes % 60 === 0
    ? `${Math.floor(minutes / 60)}h`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** `9:05`, `18:20`, on this device's clock. */
export function timeOfDay(at: number): string {
  const date = new Date(at);
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function calendarDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Days from `now`'s calendar day to `at`'s. */
function daysApart(at: Date, now: Date): number {
  return (calendarDay(at) - calendarDay(now)) / 86_400_000;
}

/** `today, 9:12`, `yesterday, 18:20`, `Nov 4, 18:20`. */
function pastTime(at: number, now: number): string {
  const date = new Date(at);
  const days = daysApart(new Date(now), date);
  const day =
    days === 0
      ? "today"
      : days === 1
        ? "yesterday"
        : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${day}, ${timeOfDay(at)}`;
}

/** Above the first message of a day: `Today, 8:52`. */
export function dayLabel(at: number, now: number): string {
  const label = pastTime(at, now);
  return `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
}

/** After a window's name: `resets at 15:40`, `resets Monday, 9:00`, `now on paid credits`. */
export function limitWindowNote(window: ChatLimitWindow, now: number): string {
  if (window.paidCredits) return "now on paid credits";
  const at = window.resetsAt === 0 ? undefined : new Date(window.resetsAt);
  if (window.usedPercent === undefined) {
    return at && daysApart(at, new Date(now)) === 0
      ? `reset at ${timeOfDay(window.resetsAt)}, no number yet`
      : "reset since, no number yet";
  }
  if (!at) return "";
  const days = daysApart(at, new Date(now));
  if (days === 0) return `resets at ${timeOfDay(window.resetsAt)}`;
  const day =
    days < 7
      ? at.toLocaleDateString("en-US", { weekday: "long" })
      : at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `resets ${day}, ${timeOfDay(window.resetsAt)}`;
}

/** `Updated 2 min ago`, `Updated today, 9:12`, `Updated yesterday, 18:20`. */
export function limitUpdatedNote({ reportedAt }: ChatLimits, now: number): string {
  const minutes = Math.floor((now - reportedAt) / 60_000);
  if (minutes < 1) return "Updated just now";
  if (minutes < 60) return `Updated ${minutes} min ago`;
  return `Updated ${pastTime(reportedAt, now)}`;
}
