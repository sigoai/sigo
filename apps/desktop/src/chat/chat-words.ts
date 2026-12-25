import type { ChatLimits, ChatLimitWindow } from "./chat-state.ts";

// The only words about a Chat that this device writes itself: they depend on its clock and time
// zone. The same as `contexts/conversations/src/client/chat-words.ts`.

const DAY_MS = 86_400_000;

/** How long something has run: `4s`, `2m`, `1h 5m`. */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
}

/** `9:05`, `18:20`. */
export function timeOfDay(at: number): string {
  const date = new Date(at);
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
}

const dayOf = (at: number) => {
  const date = new Date(at);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
};

const monthDay = (at: number) =>
  new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** `today, 9:12`, `yesterday, 18:20`, `Nov 4, 18:20`. */
function pastTime(at: number, now: number): string {
  const days = dayOf(now) - dayOf(at);
  const day = days === 0 ? "today" : days === 1 ? "yesterday" : monthDay(at);
  return `${day}, ${timeOfDay(at)}`;
}

/** Above the first message of a day: `Today, 8:52`. */
export function dayLabel(at: number, now = Date.now()): string {
  const label = pastTime(at, now);
  return `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
}

/** Whether `at` is on another day than what came before it. */
export function startsDay(before: number | undefined, at: number): boolean {
  if (at === 0 || before === 0) return false;
  return before === undefined || dayOf(before) !== dayOf(at);
}

/** After a window's name: `resets at 15:40`, `resets Monday, 9:00`, `now on paid credits`. */
export function limitWindowNote(window: ChatLimitWindow, now = Date.now()): string {
  const { resetsAt } = window;
  if (window.paidCredits) return "now on paid credits";
  const days = dayOf(resetsAt) - dayOf(now);
  if (window.usedPercent === null) {
    return resetsAt > 0 && days === 0
      ? `reset at ${timeOfDay(resetsAt)}, no number yet`
      : "reset since, no number yet";
  }
  if (resetsAt === 0) return "";
  if (days === 0) return `resets at ${timeOfDay(resetsAt)}`;
  const day =
    days < 7
      ? new Date(resetsAt).toLocaleDateString("en-US", { weekday: "long" })
      : monthDay(resetsAt);
  return `resets ${day}, ${timeOfDay(resetsAt)}`;
}

/** `Updated 2 min ago`, `Updated today, 9:12`, `Updated yesterday, 18:20`. */
export function limitUpdatedNote({ reportedAt }: ChatLimits, now = Date.now()): string {
  const minutes = Math.floor((now - reportedAt) / 60_000);
  if (minutes < 1) return "Updated just now";
  if (minutes < 60) return `Updated ${minutes} min ago`;
  return `Updated ${pastTime(reportedAt, now)}`;
}
