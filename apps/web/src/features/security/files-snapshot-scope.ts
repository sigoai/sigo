import type { FilesSnapshotCache } from "@sigo/files/client";

import {
  canUseWebLease,
  remoteFilesScope,
  webAccess,
  withWebSnapshotLock,
  type WebAccessLease,
} from "./access-scopes.ts";

const guarded = new WeakMap<WebAccessLease, FilesSnapshotCache>();

export function guardFilesCache(cache: FilesSnapshotCache, lease: WebAccessLease) {
  const current = guarded.get(lease);
  if (current) return current;
  const run = async <T>(operation: () => Promise<T>) => {
    const value = await webAccess.run(lease, () =>
      withWebSnapshotLock(lease.scope.origin, () =>
        canUseWebLease(lease) ? operation() : Promise.resolve(undefined),
      ),
    );
    return canUseWebLease(lease) ? value : undefined;
  };
  const environment = remoteFilesScope(lease.scope);
  const ownsRoot = (key: string) => key.startsWith(environment + ":");
  const scoped: FilesSnapshotCache = {
    async save(snapshot) {
      if (snapshot.environmentId === environment && ownsRoot(snapshot.rootKey)) {
        await run(() => cache.save(snapshot));
      }
    },
    async load(rootKey) {
      return ownsRoot(rootKey) ? ((await run(() => cache.load(rootKey))) ?? null) : null;
    },
    async loadLatestForEnvironment(environmentId, terminalKey) {
      if (environmentId !== environment) return null;
      return (await run(() => cache.loadLatestForEnvironment(environmentId, terminalKey))) ?? null;
    },
    async list() {
      return (
        (await run(async () =>
          (await cache.list()).filter((item) => item.environmentId === environment),
        )) ?? []
      );
    },
    async delete(rootKey) {
      if (ownsRoot(rootKey)) await run(() => cache.delete(rootKey));
    },
    async clearEnvironment(environmentId) {
      if (environmentId === environment) await run(() => cache.clearEnvironment(environmentId));
    },
    async clearAll() {
      await run(() => cache.clearEnvironment(environment));
    },
  };
  guarded.set(lease, scoped);
  return scoped;
}
