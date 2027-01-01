import {
  decodeOfflineSnapshot,
  encodeOfflineSnapshot,
  type OfflineSnapshotCursor,
} from "@sigo/state";

import { mobileAccess, mobileSnapshotAccount, type MobileAccessLease } from "./access-scopes.ts";

export function mobileOfflineSnapshot(
  lease: MobileAccessLease | undefined,
  topic: string,
  maxBytes: number,
  /** Whose record it is. It is left alone once this changes. */
  accountOf: (origin: string) => string | undefined = mobileSnapshotAccount,
) {
  if (!lease) return undefined;
  const access = lease;
  const { origin, environmentId } = access.scope;
  const accountId = accountOf(origin);
  if (!accountId || lease.signal.aborted) return undefined;
  const scope = { origin, environmentId, accountId };
  const current = () => !lease.signal.aborted && accountOf(origin) === accountId;

  function run<T>(work: () => Promise<T>): Promise<T | undefined> {
    return mobileAccess
      .run(access, async () => {
        if (!current()) return undefined;
        const value = await work();
        return current() ? value : undefined;
      })
      .catch(() => undefined);
  }

  let latest: string | undefined;
  return {
    read: () =>
      run(async () => {
        const { readMobileOfflineSnapshot } = await import("../storage/offline-snapshot-db.ts");
        const encoded = await readMobileOfflineSnapshot(scope, topic);
        return encoded === undefined ? undefined : decodeOfflineSnapshot(encoded, maxBytes);
      }),
    remove() {
      latest = undefined;
      void run(async () => {
        const { deleteMobileOfflineSnapshot } = await import("../storage/offline-snapshot-db.ts");
        if (current()) await deleteMobileOfflineSnapshot(scope, topic);
      });
    },
    save(value: unknown, cursor?: OfflineSnapshotCursor) {
      const fingerprint = JSON.stringify([cursor, value]);
      if (fingerprint === latest) return;
      const encoded = encodeOfflineSnapshot(value, maxBytes, cursor);
      if (encoded === undefined) return;
      latest = fingerprint;
      void run(async () => {
        const { writeMobileOfflineSnapshot } = await import("../storage/offline-snapshot-db.ts");
        if (!current()) return false;
        await writeMobileOfflineSnapshot(scope, topic, encoded);
        return true;
      }).then((saved) => {
        if (!saved && latest === fingerprint) latest = undefined;
      });
    },
  };
}
