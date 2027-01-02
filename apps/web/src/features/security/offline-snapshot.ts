import { environmentStreamEventSchema } from "@sigo/environment/contract";
import {
  decodeOfflineSnapshot,
  encodeOfflineSnapshot,
  type OfflineSnapshotCursor,
} from "@sigo/state";

import {
  canUseWebLease,
  webAccess,
  webSnapshotAccount,
  withWebSnapshotLock,
  type WebAccessLease,
} from "./access-scopes.ts";
import { readWebSnapshot, writeWebSnapshot } from "./offline-snapshot-db.ts";

const RENEW_MS = 12 * 60 * 60_000;

// Agents can set the terminal title to the first prompt. The assigned name is
// enough to identify a terminal offline. Live projections keep the full title.
function offlineEnvironment(value: unknown): unknown {
  const event = environmentStreamEventSchema.safeParse(value);
  if (!event.success || event.data.kind !== "snapshot") return value;
  let changed = false;
  for (const core of event.data.directory.cores) {
    for (const terminal of core.terminals) {
      if (terminal.title && (terminal.program?.agent || terminal.chatHook)) {
        terminal.title = "";
        changed = true;
      }
    }
  }
  return changed ? event.data : value;
}

export function webOfflineSnapshot(
  lease: WebAccessLease | undefined,
  topic: string,
  maxBytes: number,
) {
  if (
    !lease ||
    typeof indexedDB === "undefined" ||
    typeof navigator === "undefined" ||
    !navigator.locks
  )
    return undefined;
  const activeLease = lease;
  const { origin, environmentId } = activeLease.scope;
  const accountId = webSnapshotAccount(origin);
  if (!accountId || !canUseWebLease(lease)) return undefined;
  const scope = { origin, environmentId, accountId };
  const current = () => canUseWebLease(lease) && webSnapshotAccount(origin) === accountId;

  function run<T>(work: () => Promise<T>): Promise<T | undefined> {
    return webAccess
      .run(activeLease, () =>
        withWebSnapshotLock(origin, async () => {
          if (!current()) return undefined;
          const value = await work();
          return current() ? value : undefined;
        }),
      )
      .catch(() => undefined);
  }

  let latest: { readonly fingerprint: string; readonly savedAt: number } | undefined;
  return {
    read: () =>
      run(async () => {
        const encoded = await readWebSnapshot(scope, topic);
        const snapshot =
          encoded === undefined ? undefined : decodeOfflineSnapshot(encoded, maxBytes);
        if (!snapshot || topic !== "environment") return snapshot;
        const value = offlineEnvironment(snapshot.value);
        if (value === snapshot.value) return snapshot;
        // A cached cursor can resume only the exact publication. Migrate under
        // the same lock as a live write, preserving the original expiry.
        const migrated = encodeOfflineSnapshot(value, maxBytes, undefined, snapshot.savedAt);
        if (migrated) await writeWebSnapshot(scope, topic, migrated, snapshot.savedAt);
        return { value, savedAt: snapshot.savedAt };
      }),
    save(value: unknown, cursor?: OfflineSnapshotCursor) {
      const display = topic === "environment" ? offlineEnvironment(value) : value;
      const savedCursor = display === value ? cursor : undefined;
      const fingerprint = JSON.stringify([savedCursor, display]);
      // The same value is written again before its copy can expire.
      if (latest?.fingerprint === fingerprint && Date.now() - latest.savedAt < RENEW_MS) return;
      const encoded = encodeOfflineSnapshot(display, maxBytes, savedCursor);
      if (encoded === undefined) return;
      const saving = { fingerprint, savedAt: Date.now() };
      latest = saving;
      void run(async () => {
        await writeWebSnapshot(scope, topic, encoded);
        return true;
      }).then((saved) => {
        if (!saved && latest === saving) latest = undefined;
      });
    },
  };
}
