/** How long a computer has been offline, from the last time the account's computer list saw it online ("Offline 12 min"). */
export function offlineFor(since: Date, now: number) {
  const minutes = Math.max(0, Math.floor((now - since.getTime()) / 60_000));
  if (minutes < 60) return minutes < 1 ? "Offline" : `Offline ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Offline ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `Offline ${days} ${days === 1 ? "day" : "days"}`;
}
