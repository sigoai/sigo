import type {
  DesktopBridgeClient,
  DesktopBridgeUnsyncedChanges,
  DesktopBridgeUpdate,
} from "@sigo/desktop-bridge";

import { createUnsyncedChangesReport } from "./unsynced-changes-report.ts";

/** What the page and the updater of Desktop know of each other (ADR-0090). */
export interface DesktopUpdate {
  readonly get: () => DesktopBridgeUpdate;
  readonly subscribe: (listener: () => void) => () => void;
  /** Has the updater of the app do its next step. */
  readonly request: () => void;
  /** Counts of closed replicas stay: their changes wait on this device until they are opened again. */
  readonly reportUnsynced: (replicaId: string, unsynced: DesktopBridgeUnsyncedChanges) => void;
  /** Says the count again to a native side that may hold the one of the page before this. */
  readonly repeatUnsynced: () => void;
  readonly dispose: () => void;
}

export function createDesktopUpdate(client: DesktopBridgeClient): DesktopUpdate {
  let update: DesktopBridgeUpdate = { phase: "idle" };
  const listeners = new Set<() => void>();
  const offUpdate = client.onDesktopUpdate((next) => {
    update = next;
    for (const listener of listeners) listener();
  });
  const unsynced = createUnsyncedChangesReport(client);
  // Nothing of a signed-out account can sync any more.
  const offAccount = client.subscribe(() => {
    if (client.getSnapshot().status === "signed_out") unsynced.clear();
  });
  return {
    get: () => update,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    request: () => client.requestDesktopUpdate(),
    reportUnsynced: (replicaId, changes) => unsynced.report(replicaId, changes),
    repeatUnsynced: () => unsynced.send(),
    dispose: () => {
      offUpdate();
      offAccount();
      listeners.clear();
    },
  };
}
