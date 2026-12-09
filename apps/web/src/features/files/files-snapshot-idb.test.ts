import {
  buildFilesRootSnapshot,
  FILES_SNAPSHOT_MAX_ROOTS,
  FILES_SNAPSHOT_MAX_ROWS_PER_ROOT,
  type FilesRootSnapshot,
} from "@sigo/files/client";
import type { FilesDirEntry, FilesRootInfo } from "@sigo/files/contract";
import { describe, expect, test, vi } from "vitest";

import { signOut } from "../account/account-api.ts";
import {
  clearWebEnvironment,
  getWebAccessLease,
  loadSnapshotKey,
  remoteFilesScope,
  saveSnapshotKey,
} from "../security/access-scopes.ts";
import { guardFilesCache } from "../security/files-snapshot-scope.ts";
import {
  clearAllFilesSnapshots,
  clearEnvironmentFilesSnapshots,
  createIndexedDbFilesSnapshotCache,
  FILES_SNAPSHOT_IDB_NAME,
  FILES_SNAPSHOT_IDB_STORE,
  FILES_SNAPSHOT_IDB_VERSION,
  setBrowserFilesSnapshotCacheForTests,
  subscribeFilesSnapshotsCleared,
} from "./files-snapshot-idb.ts";

// Minimal in-memory IDBFactory implementation for Vitest (jsdom lacks native indexedDB);
// real browser IndexedDB is verified end-to-end in tooling/tests/files-offline.spec.ts.
interface FakeIndexSpec {
  readonly name: string;
  readonly keyPath: string;
}

class FakeIDBFactory {
  readonly rawRecords = new Map<string, unknown>();
  readonly createdStores: { name: string; keyPath: string | null }[] = [];
  readonly createdIndexes: FakeIndexSpec[] = [];
  private version = 0;

  open(name: string, requestedVersion = 1): IDBOpenDBRequest {
    let openErrorListener: ((event: Event) => void) | null = null;
    const request = {
      result: null as unknown as IDBDatabase,
      error: null as DOMException | null,
      onupgradeneeded: null as ((event: IDBVersionChangeEvent) => void) | null,
      onsuccess: null as ((event: Event) => void) | null,
      addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        if (type === "error") {
          openErrorListener = (ev) => {
            if (typeof listener === "function") listener(ev);
            else listener.handleEvent(ev);
          };
        }
      },
    };
    void openErrorListener;

    const records = this.rawRecords;
    const createdStores = this.createdStores;
    const createdIndexes = this.createdIndexes;

    const makeRequest = <T>(compute: () => T): IDBRequest<T> => {
      let reqErrorListener: ((ev: Event) => void) | null = null;
      const req = {
        result: undefined as unknown as T,
        error: null as DOMException | null,
        onsuccess: null as ((ev: Event) => void) | null,
        addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
          if (type === "error") {
            reqErrorListener = (ev) => {
              if (typeof listener === "function") listener(ev);
              else listener.handleEvent(ev);
            };
          }
        },
      };
      queueMicrotask(() => {
        try {
          req.result = compute();
          req.onsuccess?.(new Event("success"));
        } catch (err) {
          req.error = err as DOMException;
          reqErrorListener?.(new Event("error"));
        }
      });
      return req as unknown as IDBRequest<T>;
    };

    const db = {
      name,
      version: requestedVersion,
      objectStoreNames: {
        contains: (storeName: string) => createdStores.some((s) => s.name === storeName),
      },
      deleteObjectStore: () => {
        records.clear();
        createdStores.splice(0);
        createdIndexes.splice(0);
      },
      createObjectStore: (storeName: string, opts?: IDBObjectStoreParameters) => {
        createdStores.push({
          name: storeName,
          keyPath: typeof opts?.keyPath === "string" ? opts.keyPath : null,
        });
        return {
          createIndex: (indexName: string, keyPath: string) => {
            createdIndexes.push({ name: indexName, keyPath });
          },
        };
      },
      transaction: (_storeName: string, _mode?: IDBTransactionMode) => {
        let pending = 0;
        let finished = false;
        let txAbortListener: ((ev: Event) => void) | null = null;
        let txErrorListener: ((ev: Event) => void) | null = null;
        const tx = {
          error: null as DOMException | null,
          oncomplete: null as ((ev: Event) => void) | null,
          addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
            const cb = (ev: Event) => {
              if (typeof listener === "function") listener(ev);
              else listener.handleEvent(ev);
            };
            if (type === "abort") txAbortListener = cb;
            if (type === "error") txErrorListener = cb;
          },
          objectStore: () => ({
            put: (value: { rootKey: string }) => {
              pending += 1;
              const req = makeRequest(() => {
                records.set(value.rootKey, structuredClone(value));
                return value.rootKey;
              });
              const orig = () => {
                pending -= 1;
                maybeComplete();
              };
              queueMicrotask(orig);
              return req;
            },
            get: (key: string) => {
              pending += 1;
              const req = makeRequest(() => {
                const found = records.get(key);
                return found === undefined ? undefined : structuredClone(found);
              });
              queueMicrotask(() => {
                pending -= 1;
                maybeComplete();
              });
              return req;
            },
            getAll: () => {
              pending += 1;
              const req = makeRequest(() =>
                Array.from(records.values()).map((v) => structuredClone(v)),
              );
              queueMicrotask(() => {
                pending -= 1;
                maybeComplete();
              });
              return req;
            },
            delete: (key: string) => {
              pending += 1;
              const req = makeRequest(() => {
                records.delete(key);
                return undefined;
              });
              queueMicrotask(() => {
                pending -= 1;
                maybeComplete();
              });
              return req;
            },
            clear: () => {
              pending += 1;
              const req = makeRequest(() => {
                records.clear();
                return undefined;
              });
              queueMicrotask(() => {
                pending -= 1;
                maybeComplete();
              });
              return req;
            },
            index: (indexName: string) => {
              const spec = createdIndexes.find((i) => i.name === indexName);
              const matchValues = (query: IDBValidKey | IDBKeyRange | undefined): unknown[] => {
                const target =
                  query && typeof query === "object" && "lower" in query ? query.lower : query;
                return Array.from(records.values()).filter((rec) => {
                  if (!spec || typeof rec !== "object" || rec === null) return false;
                  return Reflect.get(rec, spec.keyPath) === target;
                });
              };
              return {
                getAll: (query?: IDBValidKey | IDBKeyRange) => {
                  pending += 1;
                  const req = makeRequest(() => matchValues(query).map((v) => structuredClone(v)));
                  queueMicrotask(() => {
                    pending -= 1;
                    maybeComplete();
                  });
                  return req;
                },
                getAllKeys: (query?: IDBValidKey | IDBKeyRange) => {
                  pending += 1;
                  const req = makeRequest(() =>
                    matchValues(query)
                      .map((v) =>
                        typeof v === "object" && v !== null ? Reflect.get(v, "rootKey") : null,
                      )
                      .filter((k): k is string => typeof k === "string"),
                  );
                  queueMicrotask(() => {
                    pending -= 1;
                    maybeComplete();
                  });
                  return req;
                },
              };
            },
          }),
        };

        const maybeComplete = () => {
          queueMicrotask(() => {
            void txAbortListener;
            void txErrorListener;
            if (!finished && pending === 0) {
              finished = true;
              tx.oncomplete?.(new Event("complete"));
            }
          });
        };

        return tx;
      },
      close: () => {},
    } as unknown as IDBDatabase;

    request.result = db;
    queueMicrotask(() => {
      if (this.version < requestedVersion) {
        const oldVersion = this.version;
        this.version = requestedVersion;
        request.onupgradeneeded?.(
          Object.assign(new Event("upgradeneeded"), { oldVersion }) as IDBVersionChangeEvent,
        );
      }
      request.onsuccess?.(new Event("success"));
    });
    return request as unknown as IDBOpenDBRequest;
  }
}

function makeRoot(handle: string, name = "sigo"): FilesRootInfo {
  return {
    handle,
    name,
    kind: "git",
    branch: "main",
    isRemoteMachine: false,
    revision: 1,
  };
}

function makeSnapshot(
  envId: string,
  handle: string,
  savedAt: number,
  options: { terminalKey?: string; entries?: FilesDirEntry[] } = {},
): FilesRootSnapshot {
  return buildFilesRootSnapshot({
    rootKey: `${envId}:${handle}`,
    environmentId: envId,
    terminalKey: options.terminalKey,
    root: makeRoot(handle, `repo-${handle}`),
    isRemoteComputer: false,
    directories: [
      {
        path: "",
        entries: options.entries ?? [{ name: "README.md", path: "README.md", kind: "file" }],
        truncated: false,
      },
    ],
    expandedPaths: [],
    changes: {
      root: handle,
      isGitRepo: true,
      entries: [{ path: "README.md", status: "modified", added: 2, removed: 0 }],
      summary: { fileCount: 1, added: 2, removed: 0 },
      unavailable: false,
    },
    savedAt,
  });
}

describe("IndexedDB FilesSnapshotCache", () => {
  test("creates schema with rootKey keyPath and indexes, enforces zero content fields, 20-root LRU, and 20,000-row cap", async () => {
    const fakeIdb = new FakeIDBFactory();
    let clock = 1_000;
    const store = createIndexedDbFilesSnapshotCache({
      dbName: FILES_SNAPSHOT_IDB_NAME,
      now: () => ++clock,
      idb: fakeIdb as unknown as IDBFactory,
    });

    // Save 20 roots
    for (let i = 1; i <= FILES_SNAPSHOT_MAX_ROOTS; i += 1) {
      await store.save(makeSnapshot("env-1", `r${i}`, 1_000 + i));
    }

    expect(fakeIdb.createdStores).toEqual([{ name: FILES_SNAPSHOT_IDB_STORE, keyPath: "rootKey" }]);
    expect(fakeIdb.createdIndexes).toEqual([
      { name: "byEnvironment", keyPath: "environmentId" },
      { name: "byAccessedAt", keyPath: "accessedAt" },
    ]);
    expect(FILES_SNAPSHOT_IDB_VERSION).toBe(2);

    // Touch r1 via load, then save r21 and r22 -> r2 and r3 must be evicted, r1 survives.
    const loadedR1 = await store.load("env-1:r1");
    expect(loadedR1?.root.name).toBe("repo-r1");

    await store.save(makeSnapshot("env-1", "r21", 2_021));
    await store.save(makeSnapshot("env-1", "r22", 2_022));

    expect(fakeIdb.rawRecords.size).toBe(20);
    expect(fakeIdb.rawRecords.has("env-1:r1")).toBe(true);
    expect(fakeIdb.rawRecords.has("env-1:r2")).toBe(false);
    expect(fakeIdb.rawRecords.has("env-1:r3")).toBe(false);
    expect(fakeIdb.rawRecords.has("env-1:r4")).toBe(true);
    expect(fakeIdb.rawRecords.has("env-1:r22")).toBe(true);

    // Inspect raw IndexedDB records directly: ZERO file content fields exist anywhere.
    for (const raw of fakeIdb.rawRecords.values()) {
      const json = JSON.stringify(raw);
      expect(json).not.toContain('"content"');
      expect(json).not.toContain('"bytes"');
      expect(json).not.toContain('"text"');
      expect(json).not.toContain('"lines"');
    }

    // Oversized root passed directly to save() is capped at 20,000 rows in IndexedDB.
    const hugeEntries: FilesDirEntry[] = Array.from({ length: 21_500 }, (_, idx) => ({
      name: `f-${idx}.ts`,
      path: `f-${idx}.ts`,
      kind: "file" as const,
    }));
    const oversized = {
      ...makeSnapshot("env-big", "huge", 9_000),
      directories: [{ path: "", entries: hugeEntries, truncated: false }],
    } as unknown as FilesRootSnapshot;
    await store.save(oversized);

    const savedHuge = await store.load("env-big:huge");
    expect(savedHuge?.directories[0]?.entries).toHaveLength(FILES_SNAPSHOT_MAX_ROWS_PER_ROOT);
    expect(savedHuge?.directories[0]?.truncated).toBe(true);
  });

  test("clearEnvironment deletes only that environment and clearAll clears everything while notifying subscribers", async () => {
    const fakeIdb = new FakeIDBFactory();
    let clock = 5_000;
    const store = createIndexedDbFilesSnapshotCache({
      now: () => ++clock,
      idb: fakeIdb as unknown as IDBFactory,
    });
    setBrowserFilesSnapshotCacheForTests(store);

    const events: (string | null)[] = [];
    const unsubscribe = subscribeFilesSnapshotsCleared((envId) => events.push(envId));

    try {
      await store.save(makeSnapshot("env-a", "h1", 100, { terminalKey: "c1:%1" }));
      await store.save(makeSnapshot("env-b", "h2", 200, { terminalKey: "c2:%1" }));

      // Corrupt record with injected content field is rejected by load().
      fakeIdb.rawRecords.set("env-b:corrupt", {
        ...makeSnapshot("env-b", "corrupt", 300),
        content: "forbidden",
      });
      expect(await store.load("env-b:corrupt")).toBeNull();

      await clearEnvironmentFilesSnapshots("env-a");
      expect(await store.loadLatestForEnvironment("env-a")).toBeNull();
      expect((await store.loadLatestForEnvironment("env-b"))?.root.handle).toBe("h2");
      expect(events).toEqual(["env-a"]);

      await clearAllFilesSnapshots();
      expect(await store.list()).toEqual([]);
      expect(fakeIdb.rawRecords.size).toBe(0);
      expect(events).toEqual(["env-a", null]);
    } finally {
      unsubscribe();
      setBrowserFilesSnapshotCacheForTests(undefined);
    }
  });

  test("clearAllFilesSnapshots swallows storage failures safely so sign-out never throws", async () => {
    const failingStore = {
      save: vi.fn(),
      load: vi.fn(),
      loadLatestForEnvironment: vi.fn(),
      list: vi.fn(),
      delete: vi.fn(),
      clearEnvironment: vi.fn().mockRejectedValue(new Error("IDB disabled")),
      clearAll: vi.fn().mockRejectedValue(new Error("IDB disabled")),
    };
    setBrowserFilesSnapshotCacheForTests(failingStore);
    try {
      await expect(clearAllFilesSnapshots()).resolves.toBeUndefined();
      await expect(clearEnvironmentFilesSnapshots("env-x")).resolves.toBeUndefined();
    } finally {
      setBrowserFilesSnapshotCacheForTests(undefined);
    }
  });

  test("drops ambiguous version 1 roots rather than restoring them under a Service", async () => {
    const fakeIdb = new FakeIDBFactory();
    await new Promise<void>((resolve) => {
      const opened = fakeIdb.open(FILES_SNAPSHOT_IDB_NAME, 1);
      opened.onupgradeneeded = () => {
        opened.result.createObjectStore(FILES_SNAPSHOT_IDB_STORE, { keyPath: "rootKey" });
      };
      opened.onsuccess = () => resolve();
    });
    fakeIdb.rawRecords.set("env:same", makeSnapshot("env", "same", 10));
    const cache = createIndexedDbFilesSnapshotCache({ idb: fakeIdb as unknown as IDBFactory });
    expect(await cache.list()).toEqual([]);
    expect(fakeIdb.rawRecords.size).toBe(0);
  });

  test("account signOut erases only its Service roots and key material", async () => {
    const fakeIdb = new FakeIDBFactory();
    const store = createIndexedDbFilesSnapshotCache({
      now: () => 10_000,
      idb: fakeIdb as unknown as IDBFactory,
    });
    setBrowserFilesSnapshotCacheForTests(store);
    const service = new URL("https://service.example");
    const first = getWebAccessLease({ origin: service.origin, environmentId: "same" });
    const second = getWebAccessLease({ origin: "https://other.example", environmentId: "same" });
    for (const lease of [first, second]) {
      await guardFilesCache(store, lease).save(
        makeSnapshot(remoteFilesScope(lease.scope), "h1", 10_000),
      );
      await saveSnapshotKey(lease, (lease === first ? "A" : "B").repeat(43));
    }
    await store.save(makeSnapshot("local", "h1", 10_000));
    localStorage.setItem("sigo:snapshot-key:same", "legacy");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    try {
      await signOut(service);
      expect(await store.loadLatestForEnvironment(remoteFilesScope(first.scope))).toBeNull();
      expect(
        (await store.loadLatestForEnvironment(remoteFilesScope(second.scope)))?.root.handle,
      ).toBe("h1");
      expect((await store.loadLatestForEnvironment("local"))?.root.handle).toBe("h1");
      expect(loadSnapshotKey(first)).toBeUndefined();
      expect(loadSnapshotKey(second)).toBe("B".repeat(43));
      expect(localStorage.getItem("sigo:snapshot-key:same")).toBeNull();
    } finally {
      fetchSpy.mockRestore();
      setBrowserFilesSnapshotCacheForTests(undefined);
    }
  });

  test("device revocation drains an already-started Files write before erasing the exact root", async () => {
    const fakeIdb = new FakeIDBFactory();
    const store = createIndexedDbFilesSnapshotCache({ idb: fakeIdb as unknown as IDBFactory });
    const lease = getWebAccessLease({ origin: "https://revoked.example", environmentId: "same" });
    const namespace = remoteFilesScope(lease.scope);
    const started = vi.fn();
    const released = vi.fn();
    const startedWriting = new Promise<void>((resolve) => started.mockImplementation(resolve));
    const waitingToFinish = new Promise<void>((resolve) => released.mockImplementation(resolve));
    const scoped = guardFilesCache(
      {
        ...store,
        async save(record) {
          started();
          await waitingToFinish;
          await store.save(record);
        },
      },
      lease,
    );
    setBrowserFilesSnapshotCacheForTests(store);
    try {
      const write = scoped.save(makeSnapshot(namespace, "late", 100));
      await startedWriting;
      const erase = clearWebEnvironment(lease);
      expect(lease.signal.aborted).toBe(true);
      expect(await scoped.loadLatestForEnvironment(namespace)).toBeNull();
      released();
      await Promise.all([write, erase]);
      expect(await store.loadLatestForEnvironment(namespace)).toBeNull();
      expect(fakeIdb.rawRecords.size).toBe(0);
    } finally {
      setBrowserFilesSnapshotCacheForTests(undefined);
    }
  });
});
