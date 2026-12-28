import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { expect, it, onTestFinished } from "vitest";

import { createIndexedDbWorkspaceStorage } from "./workspace-sync-idb.ts";

// The stored cursor says that every change up to it is stored. A device that asks the Service only for
// what came later would never learn of a change that it lost (ADR-0112).

function openStorage(indexedDB: IDBFactory) {
  const storage = createIndexedDbWorkspaceStorage({
    workspaceId: "ws",
    serviceOrigin: "https://api.test",
    indexedDB,
  });
  onTestFinished(() => storage.close());
  return storage;
}

type Storage = ReturnType<typeof openStorage>;

const snapshot = (storage: Storage, seq: number, ids: readonly string[]) =>
  storage.saveSnapshot({
    seq,
    workspaceKey: "WS",
    role: "owner",
    collections: { items: ids.map((id) => ({ id })) },
  });

const change = (storage: Storage, seq: number, id = `item-${String(seq)}`) =>
  storage.saveDelta({
    seq,
    partition: null,
    change: {
      seq,
      collection: "items",
      op: "upsert",
      entityId: id,
      payload: { id },
      actorAccountId: null,
      createdAt: 1,
    },
  });

const chunk = (storage: Storage, id: string) =>
  storage.partitions.saveChunk({ collection: "notes", items: [{ id }], partitions: ["p"] });

/** What another start of the app finds. */
async function stored(indexedDB: IDBFactory) {
  const storage = openStorage(indexedDB);
  const state = await storage.loadInitialState();
  const { isComplete } = await storage.partitions.readPartition("p", ["notes"]);
  const items = state?.collections["items"]?.map(({ id }) => id);
  return { seq: state?.seq, items, isComplete };
}

/** Lets the next `count` writes of a record fail that `matches`. */
function failNextPut(count: number, matches: (value: Record<string, unknown>) => boolean) {
  const original = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, "put");
  let left = count;
  const put = original?.value as IDBObjectStore["put"];
  IDBObjectStore.prototype.put = function failing(value: Record<string, unknown>, ...rest) {
    if (left > 0 && matches(value)) {
      left -= 1;
      throw new DOMException("Full", "QuotaExceededError");
    }
    return put.call(this, value, ...rest);
  };
  onTestFinished(() => {
    IDBObjectStore.prototype.put = put;
  });
}

it("does not move past a change that was not stored until a snapshot is", async () => {
  const indexedDB = new IDBFactory();
  const storage = openStorage(indexedDB);
  await snapshot(storage, 1, ["old"]);
  failNextPut(1, ({ id }) => id === "item-2");
  await expect(change(storage, 2)).rejects.toThrow("Full");
  await change(storage, 3);
  await storage.saveMetadata({ workspaceKey: "WS", role: "guest" });
  await storage.removeSuperseded();
  await change(storage, 4);
  expect(await stored(indexedDB)).toMatchObject({ seq: 1, items: ["old", "item-3", "item-4"] });

  await snapshot(storage, 5, ["old", "item-2"]);
  await change(storage, 6);
  expect(await stored(indexedDB)).toMatchObject({ seq: 6, items: ["old", "item-2", "item-6"] });
});

it("stays behind when only the cursor of a change could not be stored", async () => {
  const indexedDB = new IDBFactory();
  const storage = openStorage(indexedDB);
  await snapshot(storage, 1, []);
  failNextPut(1, ({ key }) => key === "state");
  await expect(change(storage, 2)).rejects.toThrow("Full");
  await change(storage, 3);
  // Nothing of the failed write is there either.
  expect(await stored(indexedDB)).toMatchObject({ seq: 1, items: ["item-3"] });
});

it("keeps the replica as it was when a snapshot cannot be stored to its end", async () => {
  const indexedDB = new IDBFactory();
  const storage = openStorage(indexedDB);
  await snapshot(storage, 1, ["old"]);
  await chunk(storage, "a");
  await storage.partitions.finish(["notes"]);
  failNextPut(1, ({ key }) => key === "state");
  await expect(snapshot(storage, 5, ["new"])).rejects.toThrow("Full");
  await expect(chunk(storage, "b")).rejects.toThrow("not stored");
  expect(await stored(indexedDB)).toEqual({ seq: 1, items: ["old"], isComplete: true });
  await change(storage, 6);
  expect(await stored(indexedDB)).toMatchObject({ seq: 1, items: ["old", "item-6"] });
});

it("never calls a snapshot complete that lacks a chunk", async () => {
  const indexedDB = new IDBFactory();
  const storage = openStorage(indexedDB);
  await snapshot(storage, 1, ["old"]);
  await chunk(storage, "a");
  failNextPut(1, ({ collection }) => collection === "notes");
  await expect(chunk(storage, "b")).rejects.toThrow("Full");
  await expect(chunk(storage, "c")).rejects.toThrow("not stored");
  await expect(storage.partitions.finish(["notes"])).rejects.toThrow("not stored");
  expect(await stored(indexedDB)).toMatchObject({ isComplete: false });

  await snapshot(storage, 2, ["old"]);
  await chunk(storage, "a");
  await storage.partitions.finish(["notes"]);
  expect(await stored(indexedDB)).toMatchObject({ seq: 2, isComplete: true });
});

it("lets another tab go on from the stored cursor", async () => {
  const indexedDB = new IDBFactory();
  const first = openStorage(indexedDB);
  await snapshot(first, 1, []);
  failNextPut(1, ({ id }) => id === "item-2");
  await expect(change(first, 2)).rejects.toThrow("Full");

  // It takes over, reads the cursor and gets both changes from the Service.
  const second = openStorage(indexedDB);
  expect((await second.loadInitialState())?.seq).toBe(1);
  await change(second, 2);
  await change(second, 3);
  expect(await stored(indexedDB)).toMatchObject({ seq: 3, items: ["item-2", "item-3"] });
  // The first one still cannot move the cursor.
  await change(first, 4);
  expect(await stored(indexedDB)).toMatchObject({ seq: 3 });
});

it("finds an earlier row again when it could not be removed", async () => {
  const indexedDB = new IDBFactory();
  const storage = openStorage(indexedDB);
  await snapshot(storage, 1, ["old", "kept"]);
  await change(storage, 2, "old");
  failNextPut(1, ({ key }) => key === "snapshot:0");
  await expect(storage.removeSuperseded()).rejects.toThrow("Full");
  let written: unknown;
  failNextPut(1, (value) => {
    if (value["key"] === "snapshot:0") written = value["items"];
    return false;
  });
  await storage.removeSuperseded();
  expect(written).toEqual([{ id: "kept" }]);
});
