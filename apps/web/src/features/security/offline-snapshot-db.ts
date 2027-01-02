import {
  offlineSnapshotBytes,
  offlineSnapshotKey,
  offlineSnapshotTtl,
  type OfflineSnapshotScope,
} from "@sigo/state";
import { z } from "zod";

const DATABASE = "sigo.offline-snapshots.v1";
const STORE = "snapshot";
const MAX_CONVERSATIONS = 20;
const MAX_CONVERSATION_BYTES = 2 * 1024 * 1024;

const rowSchema = z.object({
  key: z.string(),
  origin: z.string(),
  accountId: z.string(),
  environmentId: z.string(),
  topic: z.string(),
  encoded: z.string(),
  savedAt: z.number(),
});

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result), { once: true });
    request.addEventListener(
      "error",
      () => reject(request.error ?? new Error("Offline snapshot request failed.")),
      { once: true },
    );
  });
}

function openSnapshotDatabase(): Promise<IDBDatabase> {
  const request = indexedDB.open(DATABASE, 1);
  request.addEventListener(
    "upgradeneeded",
    () => {
      const store = request.result.createObjectStore(STORE, { keyPath: "key" });
      store.createIndex("origin", "origin");
    },
    { once: true },
  );
  return result(request);
}

async function snapshotTransaction<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const database = await openSnapshotDatabase();
  try {
    const transaction = database.transaction(STORE, mode);
    const complete = new Promise<void>((resolve, reject) => {
      transaction.addEventListener("complete", () => resolve(), { once: true });
      transaction.addEventListener(
        "abort",
        () => reject(transaction.error ?? new Error("Offline snapshot transaction closed.")),
        { once: true },
      );
    });
    void complete.catch(() => {});
    try {
      const value = await work(transaction.objectStore(STORE));
      await complete;
      return value;
    } catch (error) {
      if (transaction.error === null) {
        try {
          transaction.abort();
        } catch {
          /* The transaction already ended. */
        }
      }
      throw error;
    }
  } finally {
    database.close();
  }
}

export async function readWebSnapshot(scope: OfflineSnapshotScope, topic: string) {
  return snapshotTransaction("readonly", async (store) => {
    const row = rowSchema.safeParse(await result(store.get(offlineSnapshotKey(scope, topic))));
    return row.success ? row.data.encoded : undefined;
  });
}

/** What a computer sends only to a browser that it trusts. */
const TRUST_TOPICS: ReadonlySet<string> = new Set(["environment", "inbox"]);

/**
 * Computers whose live state this account has read here; revoking one or signing out erases it. Copies that have
 * expired are deleted on the way.
 */
export async function webSnapshotEnvironments(origin: string, accountId: string) {
  return snapshotTransaction("readwrite", async (store) => {
    const rows = z.array(z.unknown()).parse(await result(store.index("origin").getAll(origin)));
    const environments: string[] = [];
    for (const row of rows) {
      const { success, data } = rowSchema.safeParse(row);
      if (!success) continue;
      if (Date.now() - data.savedAt >= offlineSnapshotTtl) await result(store.delete(data.key));
      else if (data.accountId === accountId && TRUST_TOPICS.has(data.topic))
        environments.push(data.environmentId);
    }
    return environments;
  });
}

export async function writeWebSnapshot(
  scope: OfflineSnapshotScope,
  topic: string,
  encoded: string,
  savedAt = Date.now(),
) {
  await snapshotTransaction("readwrite", async (store) => {
    await result(
      store.put({
        ...scope,
        topic,
        encoded,
        key: offlineSnapshotKey(scope, topic),
        savedAt,
      }),
    );
    if (!topic.startsWith("conversation:")) return;
    const rows = z
      .array(z.unknown())
      .parse(await result(store.index("origin").getAll(scope.origin)));
    const conversations = rows.flatMap((row) => {
      const parsed = rowSchema.safeParse(row);
      return parsed.success &&
        parsed.data.accountId === scope.accountId &&
        parsed.data.topic.startsWith("conversation:")
        ? [parsed.data]
        : [];
    });
    conversations.sort((left, right) => right.savedAt - left.savedAt);
    let bytes = 0;
    for (const [index, row] of conversations.entries()) {
      bytes += offlineSnapshotBytes(row.encoded);
      if (
        index >= MAX_CONVERSATIONS ||
        bytes > MAX_CONVERSATION_BYTES ||
        Date.now() - row.savedAt >= offlineSnapshotTtl
      ) {
        await result(store.delete(row.key));
      }
    }
  });
}

export async function eraseWebOfflineSnapshots(scope: { origin: string; environmentId?: string }) {
  if (typeof indexedDB === "undefined") return;
  await snapshotTransaction("readwrite", async (store) => {
    const rows = z
      .array(z.unknown())
      .parse(await result(store.index("origin").getAll(scope.origin)));
    for (const row of rows) {
      const parsed = rowSchema.safeParse(row);
      if (
        parsed.success &&
        (!scope.environmentId || parsed.data.environmentId === scope.environmentId)
      )
        await result(store.delete(parsed.data.key));
    }
  });
}
