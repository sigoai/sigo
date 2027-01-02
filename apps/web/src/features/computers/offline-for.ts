/** The time since `since`, or nothing while it is under a minute. */
export function elapsed(since: Date, now: number, full = false) {
  const minutes = Math.floor((now - since.getTime()) / 60_000);
  if (minutes < 1) return "";
  if (minutes < 60) {
    if (!full) return `${minutes} min`;
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/** How long a computer has been offline, from the last time the account's computer list saw it online ("Offline 12 min"). */
export function offlineFor(since: Date, now: number) {
  return `Offline ${elapsed(since, now)}`.trimEnd();
}

/** The last day on which an old computer still works as before, "2027-01-24" in the words of the board. */
function updateBy(day: string) {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const at = new Date(year, month - 1, date);
  return `Update Sigo by ${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
}

/**
 * The state of a computer in Settings > Devices (DeskDevices board): "Offline for 2 days". One that is online has none,
 * and one that is too old says only that.
 */
export function computerState(
  computer: { online: boolean; lastSeenAt: Date | null; updateBy?: string | undefined },
  now: number,
) {
  if (computer.updateBy) return updateBy(computer.updateBy);
  if (computer.online) return "";
  const time = computer.lastSeenAt && elapsed(computer.lastSeenAt, now);
  return time ? `Offline for ${time}` : "Offline";
}
