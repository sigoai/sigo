import type { CollabRevisionSummary } from "@sigo/collab/schema";
import type { WorkspaceMember } from "@sigo/workspaces/contract";

function count(n: number) {
  return (
    ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"][n] ?? String(n)
  );
}
function parts(n: number) {
  return `${count(n)} ${n === 1 ? "part" : "parts"}`;
}

export function versionLabel(version: CollabRevisionSummary, now: number) {
  if (version.name) return version.name;
  if (version.cause === "start") return "Versions start here";
  if (version.cause === "restore" && version.restoredFromCreatedAt !== null)
    return "Restored from " + versionTime(version.restoredFromCreatedAt, now).source;
  const c = version.changes;
  if (!c) return "Edited";
  const changes: string[] = [];
  for (const [verb, n] of [
    ["added", c.added],
    ["edited", c.modified],
    ["removed", c.deleted],
  ] as const) {
    if (n) changes.push(verb + " " + (changes.length ? count(n) : parts(n)));
  }
  if (c.moved) changes.push(changes.length ? "moved some" : "moved some parts");
  if (changes.length + Number(c.titleChanged) >= 3)
    return (
      "Changed " +
      (c.titleChanged ? "the title and " : "") +
      parts(c.added + c.modified + c.deleted)
    );
  if (c.titleChanged) changes.unshift("edited the title");
  const label = changes.join(", ");
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "Edited";
}

function join(names: string[]) {
  return names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names.at(-1);
}

export function versionAuthors(
  editors: CollabRevisionSummary["editors"],
  members: readonly WorkspaceMember[],
) {
  const names = editors.map(({ accountId, name }) => {
    const member = members.find((m) => m.accountId === accountId);
    if (member) return member.name;
    if (!members.length) return name;
    return name ? name + " (Former member)" : "Former member";
  });
  return {
    full: join(names),
    short:
      names.length > 3
        ? join([...names.slice(0, 2), String(names.length - 2) + " others"])
        : join(names),
  };
}

export function versionTime(timestamp: number, now: number) {
  const date = new Date(timestamp),
    today = new Date(now);
  const day = date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(today.getFullYear() !== date.getFullYear() && { year: "numeric" }),
  });
  const clock = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const sameDay = date.toDateString() === today.toDateString();
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60000));
  const [n, unit] =
    minutes < 60
      ? ([minutes, "minute"] as const)
      : minutes < 1440
        ? ([Math.floor(minutes / 60), "hour"] as const)
        : ([Math.floor(minutes / 1440), "day"] as const);
  return {
    source: sameDay ? clock : day + ", " + clock,
    notice: sameDay ? clock : day,
    short: minutes === 0 ? "now" : minutes < 2880 ? String(n) + unit.charAt(0) : day,
    long:
      minutes === 0
        ? "just now"
        : minutes < 2880
          ? `${String(n)} ${unit}${n === 1 ? "" : "s"} ago`
          : "on " + day,
    tooltip: date.toLocaleString(),
  };
}
