import { accountQueryKeys } from "@sigo/accounts/headless";
import { offlineSnapshotKey, type OfflineSnapshotScope } from "@sigo/state";
import { createSigoQueryClient } from "@sigo/state/react";
import { afterEach, expect, it, vi } from "vitest";

import {
  authorizeWebEnvironment,
  bindWebAccessQueries,
  clearWebEnvironment,
  clearWebService,
  getWebAccessLease,
} from "./access-scopes.ts";
import { webOfflineSnapshot } from "./offline-snapshot.ts";

const storage = vi.hoisted(() => {
  const records = new Map<string, { scope: OfflineSnapshotScope; value: string }>();
  return { records, refuseErase: false, writes: 0 };
});

vi.mock("./offline-snapshot-db.ts", () => ({
  async readWebSnapshot(scope: OfflineSnapshotScope, topic: string) {
    return storage.records.get(offlineSnapshotKey(scope, topic))?.value;
  },
  async writeWebSnapshot(scope: OfflineSnapshotScope, topic: string, value: string) {
    storage.records.set(offlineSnapshotKey(scope, topic), { scope, value });
    storage.writes++;
  },
  async eraseWebOfflineSnapshots(scope: { origin: string; environmentId?: string }) {
    if (storage.refuseErase) throw new Error("IndexedDB unavailable");
    for (const [key, row] of storage.records) {
      if (
        row.scope.origin === scope.origin &&
        (scope.environmentId === undefined || row.scope.environmentId === scope.environmentId)
      )
        storage.records.delete(key);
    }
  },
}));
vi.mock("../files/files-snapshot-idb.ts", () => ({
  getBrowserFilesSnapshotCache: () => ({
    clearEnvironment: vi.fn(),
    list: vi.fn(async () => []),
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  storage.records.clear();
  storage.refuseErase = false;
  storage.writes = 0;
});

it("fences delayed writes across revocation, erase retries and Account changes", async () => {
  vi.stubGlobal("indexedDB", undefined);
  const catalog = createSigoQueryClient();
  const stop = bindWebAccessQueries(catalog);
  const origin = "https://offline-fence.example";
  const neighbor = "https://other-offline-fence.example";
  const scope = { origin, environmentId: "same" };
  const sibling = { ...scope, origin: neighbor };
  const pendingLocks: (() => Promise<unknown>)[] = [];
  vi.stubGlobal("navigator", {
    locks: {
      request<T>(_key: string, effect: () => Promise<T>) {
        return new Promise<T>((resolve, reject) =>
          pendingLocks.push(() => effect().then(resolve, reject)),
        );
      },
    },
  });
  vi.stubGlobal("indexedDB", {});
  const session = (id: string) => ({
    user: { id, name: id, email: id + "@example.test" },
    session: { expiresAt: new Date(Date.now() + 60000) },
  });

  async function throughLocks() {
    await vi.waitFor(() => expect(pendingLocks.length).toBeGreaterThan(0));
    while (pendingLocks.length > 0) await pendingLocks.shift()?.();
  }

  try {
    catalog.setQueryData(accountQueryKeys.session(origin), session("same-account"));
    catalog.setQueryData(accountQueryKeys.session(neighbor), session("same-account"));
    const lease = getWebAccessLease(scope);
    const previous = webOfflineSnapshot(lease, "environment", 400)!;
    const peer = webOfflineSnapshot(getWebAccessLease(sibling), "environment", 400)!;
    const cursor = { generation: "12345678-1234-4234-8234-123456789abc", seq: 1 };
    previous.save({ name: "Previous Account" }, cursor);
    peer.save({ name: "Other Service" }, cursor);
    await throughLocks();
    expect(storage.records.size).toBe(2);

    previous.save({ name: "Delayed old tab" }, { ...cursor, seq: 2 });
    storage.refuseErase = true;
    const clearing = clearWebEnvironment(lease);
    await throughLocks();
    await clearing;
    expect(lease.signal.aborted).toBe(true);
    expect(webOfflineSnapshot(getWebAccessLease(scope), "environment", 400)).toBeUndefined();
    expect(storage.writes).toBe(2);

    storage.refuseErase = false;
    const reopening = authorizeWebEnvironment(scope);
    await throughLocks();
    await reopening;
    expect(storage.records.size).toBe(1);

    catalog.setQueryData(accountQueryKeys.session(origin), session("second-account"));
    const fresh = webOfflineSnapshot(getWebAccessLease(scope), "environment", 400)!;
    fresh.save({ name: "Second Account" }, cursor);
    await throughLocks();
    expect(storage.records.size).toBe(2);

    const signingOut = clearWebService(origin);
    await throughLocks();
    await signingOut;
    expect([...storage.records.values()].map(({ scope }) => scope.origin)).toEqual([neighbor]);
  } finally {
    stop();
    catalog.clear();
  }
});

it("opens no durable snapshot when the browser cannot lock it across tabs", () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("navigator", {});
  const lease = getWebAccessLease({
    origin: "https://no-locks.example",
    environmentId: "computer",
  });
  expect(webOfflineSnapshot(lease, "environment", 400)).toBeUndefined();
  expect(storage.writes).toBe(0);
});
