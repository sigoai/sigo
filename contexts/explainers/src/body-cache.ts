import { openDB, type DBSchema } from "idb";

import {
  explainerVersionSchema,
  type ExplainerSourceComparison,
  type ExplainerVersion,
  type ExplainerVersionKey,
} from "./contract.ts";

export interface ExplainerCacheScope {
  origin: string;
  accountId: string;
}

interface CacheRow extends ExplainerCacheScope {
  content: ExplainerVersion;
  usedAt: number;
}

interface CacheDb extends DBSchema {
  versions: {
    value: CacheRow;
    key: [string, string, string, number];
    indexes: {
      account: [string, string];
      service: string;
      recency: [string, string, number, number];
    };
  };
}

const DB_NAME = "sigo-explainer-reader:v1";
const MAX_CACHE_VERSIONS = 8;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;

function openCache() {
  return openDB<CacheDb>(DB_NAME, 1, {
    upgrade(db) {
      const store = db.createObjectStore("versions", {
        keyPath: ["origin", "accountId", "content.id", "content.version"],
      });
      store.createIndex("account", ["origin", "accountId"]);
      store.createIndex("service", "origin");
      store.createIndex("recency", ["origin", "accountId", "usedAt", "content.bytes"]);
    },
  });
}

export async function readExplainerBody(
  scope: ExplainerCacheScope,
  key: ExplainerVersionKey,
): Promise<ExplainerVersion | undefined> {
  const db = await openCache();
  try {
    const tx = db.transaction("versions", "readwrite");
    const row = await tx.store.get([scope.origin, scope.accountId, key.id, key.version]);
    const parsed = explainerVersionSchema.safeParse(row?.content);
    if (row && parsed.success) await tx.store.put({ ...row, usedAt: Date.now() });
    await tx.done;
    return parsed.success ? parsed.data : undefined;
  } finally {
    db.close();
  }
}

export async function writeExplainerBody(
  scope: ExplainerCacheScope,
  content: ExplainerVersion,
): Promise<void> {
  const db = await openCache();
  try {
    const tx = db.transaction("versions", "readwrite");
    const previous = await tx.store.get([
      scope.origin,
      scope.accountId,
      content.id,
      content.version,
    ]);
    const comparison = previous?.content.sourceComparison;
    const keepPreviousComparison =
      comparison && comparison.comparedAt > (content.sourceComparison?.comparedAt ?? -1);
    const keepPreviousCheck =
      previous?.content.checkedAt !== undefined &&
      previous.content.checkedAt > (content.checkedAt ?? -1);
    const saved: ExplainerVersion = {
      ...content,
      ...(keepPreviousComparison && { sourceComparison: comparison }),
      ...(keepPreviousCheck && {
        checkedAt: previous.content.checkedAt,
        ...(previous.content.checkedCommit && { checkedCommit: previous.content.checkedCommit }),
      }),
    };
    await tx.store.put({ ...scope, content: saved, usedAt: Date.now() });
    const range = IDBKeyRange.bound(
      [scope.origin, scope.accountId, 0, 0],
      [scope.origin, scope.accountId, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
    );
    let entries = 0;
    let bytes = 0;
    let cursor = await tx.store.index("recency").openKeyCursor(range, "prev");
    while (cursor) {
      entries += 1;
      bytes += cursor.key[3];
      if (entries > MAX_CACHE_VERSIONS || bytes > MAX_CACHE_BYTES) {
        await tx.store.delete(cursor.primaryKey);
      }
      cursor = await cursor.continue();
    }
    await tx.done;
  } finally {
    db.close();
  }
}

export async function eraseExplainerBodies(origin: string, accountId?: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openCache();
  try {
    const tx = db.transaction("versions", "readwrite");
    const keys = accountId
      ? await tx.store.index("account").getAllKeys([origin, accountId])
      : await tx.store.index("service").getAllKeys(origin);
    await Promise.all(keys.map((key) => tx.store.delete(key)));
    await tx.done;
  } finally {
    db.close();
  }
}

export async function retainExplainerBodies(
  scope: ExplainerCacheScope,
  activeIds: ReadonlySet<string>,
): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openCache();
  try {
    const tx = db.transaction("versions", "readwrite");
    const keys = await tx.store.index("account").getAllKeys([scope.origin, scope.accountId]);
    await Promise.all(
      keys.filter(([, , id]) => !activeIds.has(id)).map((key) => tx.store.delete(key)),
    );
    await tx.done;
  } finally {
    db.close();
  }
}

export async function updateCachedSourceComparison(
  scope: ExplainerCacheScope,
  key: ExplainerVersionKey,
  comparison: ExplainerSourceComparison,
): Promise<void> {
  const db = await openCache();
  try {
    const tx = db.transaction("versions", "readwrite");
    const row = await tx.store.get([scope.origin, scope.accountId, key.id, key.version]);
    if (row && comparison.comparedAt > (row.content.sourceComparison?.comparedAt ?? -1))
      await tx.store.put({ ...row, content: { ...row.content, sourceComparison: comparison } });
    await tx.done;
  } finally {
    db.close();
  }
}
