import type { DesktopBridgeClient, DesktopBridgeUnsyncedChanges } from "@sigo/desktop-bridge";

/** Tells native what all replicas together have not synced yet, whenever that changes. */
export function createUnsyncedChangesReport(
  client: Pick<DesktopBridgeClient, "reportUnsyncedChanges">,
) {
  const byReplica = new Map<string, DesktopBridgeUnsyncedChanges>();
  let last: DesktopBridgeUnsyncedChanges = { changes: 0, syncStopped: false };

  function sendWhenChanged(): void {
    const waiting = [...byReplica.values()].filter(({ changes }) => changes > 0);
    const next = {
      changes: waiting.reduce((sum, { changes }) => sum + changes, 0),
      // While one replica can still sync, waiting for it makes sense.
      syncStopped: waiting.length > 0 && waiting.every(({ syncStopped }) => syncStopped),
    };
    if (next.changes === last.changes && next.syncStopped === last.syncStopped) return;
    last = next;
    client.reportUnsyncedChanges(next);
  }

  return {
    send: () => client.reportUnsyncedChanges(last),
    report(replicaId: string, unsynced: DesktopBridgeUnsyncedChanges): void {
      byReplica.set(replicaId, unsynced);
      sendWhenChanged();
    },
    clear(): void {
      byReplica.clear();
      sendWhenChanged();
    },
  };
}
