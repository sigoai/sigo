/** The time since `since`, or nothing while it is under a minute. */
function elapsed(since: Date, now: number) {
  const minutes = Math.floor((now - since.getTime()) / 60_000);
  if (minutes < 1) return "";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/** How long a computer has been offline, from the last time the account's computer list saw it online ("Offline 12 min"). */
export function offlineFor(since: Date, now: number) {
  return `Offline ${elapsed(since, now)}`.trimEnd();
}

/** The same in the words of Settings > Devices (DeskDevices board): "Offline for 2 days". */
export function offlineState(since: Date | null, now: number) {
  const time = since && elapsed(since, now);
  return time ? `Offline for ${time}` : "Offline";
}
