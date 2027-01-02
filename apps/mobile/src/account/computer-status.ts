/** Status line for the computer list rows: relay with E2EE when online, rough elapsed time when offline. */
export function computerStatus(
  computer: { online: boolean; lastSeenAt: Date | null },
  now: number,
): string {
  if (computer.online) return "Online · Relay · end-to-end encrypted";
  if (!computer.lastSeenAt) return "Offline";
  const minutes = Math.floor((now - computer.lastSeenAt.getTime()) / 60_000);
  if (minutes < 1) return "Offline";
  if (minutes < 60) return `Offline ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "Offline 1 hour" : `Offline ${hours} hours`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "Offline 1 day" : `Offline ${days} days`;
}
