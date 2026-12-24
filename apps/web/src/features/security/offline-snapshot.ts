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
        return encoded === undefined ? undefined : decodeOfflineSnapshot(encoded, maxBytes);
      }),
    save(value: unknown, cursor?: OfflineSnapshotCursor) {
      const fingerprint = JSON.stringify([cursor, value]);
      // The same value is written again before its copy can expire.
      if (latest?.fingerprint === fingerprint && Date.now() - latest.savedAt < RENEW_MS) return;
      const encoded = encodeOfflineSnapshot(value, maxBytes, cursor);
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
