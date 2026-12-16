import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearAllDocumentSearchIndexes,
  clearWorkspaceDocumentSearchIndex,
  createIndexedDbDocumentSearchPersistence,
  createWorkspaceDocumentSearchIndex,
} from "../client.ts";
import { createDocumentId, createWorkspaceDocumentListItem } from "../contract.ts";

function makeDoc(
  title: string,
  overrides: Partial<ReturnType<typeof createWorkspaceDocumentListItem>> = {},
) {
  const id = overrides.id ?? createDocumentId();
  return {
    ...createWorkspaceDocumentListItem({ id, title }, 1_000, "owner"),
    ...overrides,
  };
}

describe("client MiniSearch Document search index & idle-debounced IndexedDB persistence", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("indexes synced titles + cached bodies, matches CJK & English prefixes, and excludes deleted docs", () => {
    const index = createWorkspaceDocumentSearchIndex({
      workspaceId: "ws-1",
      persistence: null,
    });

    const visitedDoc = makeDoc("Architecture Overview");
    const unvisitedDoc = makeDoc("Offline Runbook");
    const titleMatchDoc = makeDoc("TypeScript Style Guide");

    index.syncMetadata([visitedDoc, unvisitedDoc, titleMatchDoc]);
    index.upsertBody(
      visitedDoc.id,
      "我们采用全栈架构设计来实现中文词语检索，同时支持日本語テキスト和データベース同期以及 TypeScript 前缀搜索。",
    );

    // Unvisited Document searchable by title.
    expect(index.search("Offline Runbook").map((h) => h.documentId)).toEqual([unvisitedDoc.id]);

    // Visited Document searchable by Chinese word, Japanese word, Katakana prefix, and English prefix.
    const zhHits = index.search("中文词语");
    expect(zhHits).toHaveLength(1);
    expect(zhHits[0]).toMatchObject({
      workspaceId: "ws-1",
      documentId: visitedDoc.id,
      matchedIn: "body",
    });
    expect(zhHits[0]?.snippet).toContain("中文词语检索");
    expect(zhHits[0]?.snippet).not.toContain("中文 词语");

    expect(index.search("日本語").map((h) => h.documentId)).toEqual([visitedDoc.id]);
    expect(index.search("データ").map((h) => h.documentId)).toEqual([visitedDoc.id]);

    // English prefix matches both; title hit ranks ahead of body hit.
    const enHits = index.search("types");
    expect(enHits.map((h) => h.documentId)).toEqual([titleMatchDoc.id, visitedDoc.id]);
    expect(enHits[0]?.matchedIn).toBe("title");
    expect(enHits[1]?.matchedIn).toBe("body");

    // Soft-deleted Document is immediately discarded from the index.
    index.syncMetadata([{ ...visitedDoc, deletedAt: 2_000 }, unvisitedDoc, titleMatchDoc]);
    expect(index.search("中文词语")).toEqual([]);
    expect(index.search("Architecture")).toEqual([]);

    // Restoring the Document makes it searchable again with its cached body preserved or re-supplied.
    index.syncMetadata([visitedDoc, unvisitedDoc, titleMatchDoc]);
    index.upsertBody(visitedDoc.id, "恢复后的中文词语正文内容");
    expect(index.search("中文词语").map((h) => h.documentId)).toEqual([visitedDoc.id]);

    index.dispose();
  });

  it("coalesces rapid updates into one idle-debounced IndexedDB write and restores across reloads", async () => {
    vi.useFakeTimers();
    const dbName = `sigo-doc-search-test-${crypto.randomUUID()}`;
    const basePersistence = createIndexedDbDocumentSearchPersistence(dbName);
    const saveSpy = vi.fn(basePersistence.save);
    const persistence = { ...basePersistence, save: saveSpy };

    const idleQueue: Array<() => void> = [];
    const index = createWorkspaceDocumentSearchIndex({
      workspaceId: "ws-debounced",
      persistence,
      debounceMs: 500,
      scheduleIdle: (cb) => {
        idleQueue.push(cb);
        return idleQueue.length;
      },
      cancelIdle: () => {
        idleQueue.length = 0;
      },
    });

    const doc = makeDoc("Live Typing Spec");
    index.syncMetadata([doc]);
    for (let i = 0; i < 20; i += 1) {
      index.upsertBody(doc.id, `Draft revision ${String(i)} with 中文词语检索 and TypeScript`);
    }

    // No synchronous or immediate write during rapid edits.
    expect(saveSpy).not.toHaveBeenCalled();
    expect(idleQueue).toHaveLength(0);

    // Advance past debounce window: schedules exactly one idle callback, still not written until idle runs.
    await vi.advanceTimersByTimeAsync(500);
    expect(idleQueue).toHaveLength(1);
    expect(saveSpy).not.toHaveBeenCalled();

    // Run idle callback and wait for persistence microtasks.
    vi.useRealTimers();
    idleQueue.shift()?.();
    await index.flush();
    expect(saveSpy).toHaveBeenCalledTimes(1);
    index.dispose();

    // Reload into a brand-new index instance from IndexedDB without calling syncMetadata/upsertBody.
    const reloaded = createWorkspaceDocumentSearchIndex({
      workspaceId: "ws-debounced",
      persistence: basePersistence,
    });
    await reloaded.hydrate();
    const hits = reloaded.search("中文词语");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      workspaceId: "ws-debounced",
      documentId: doc.id,
      title: "Live Typing Spec",
      matchedIn: "body",
    });
    expect(hits[0]?.snippet).toContain("Draft revision 19");
    reloaded.dispose();
  });

  it("wipes Workspace or all persisted indexes on revocation and sign-out", async () => {
    const dbName = `sigo-doc-search-wipe-${crypto.randomUUID()}`;
    const persistence = createIndexedDbDocumentSearchPersistence(dbName);
    const ws1 = createWorkspaceDocumentSearchIndex({ workspaceId: "ws-1", persistence });
    const ws2 = createWorkspaceDocumentSearchIndex({ workspaceId: "ws-2", persistence });

    ws1.syncMetadata([makeDoc("Workspace One Spec")]);
    ws2.syncMetadata([makeDoc("Workspace Two Spec")]);
    await Promise.all([ws1.flush(), ws2.flush()]);
    ws1.dispose();
    ws2.dispose();

    expect(await persistence.load("ws-1")).not.toBeNull();
    expect(await persistence.load("ws-2")).not.toBeNull();

    await clearWorkspaceDocumentSearchIndex("ws-1", persistence);
    expect(await persistence.load("ws-1")).toBeNull();
    expect(await persistence.load("ws-2")).not.toBeNull();

    await clearAllDocumentSearchIndexes(persistence);
    expect(await persistence.load("ws-2")).toBeNull();
  });

  it("never resurrects soft-deleted Documents via upsertBody, removeDocument, or delayed hydrate", async () => {
    const dbName = `sigo-doc-search-deleted-${crypto.randomUUID()}`;
    const persistence = createIndexedDbDocumentSearchPersistence(dbName);
    const activeDoc = makeDoc("Live Runbook");
    const deletedDoc = makeDoc("Secret Draft");

    // Seed persisted IndexedDB snapshot containing BOTH documents before soft-delete happened.
    const seed = createWorkspaceDocumentSearchIndex({ workspaceId: "ws-del", persistence });
    seed.syncMetadata([activeDoc, deletedDoc]);
    seed.upsertBody(activeDoc.id, "Active runbook content alpha");
    seed.upsertBody(deletedDoc.id, "Secret draft content phoenix");
    await seed.flush();
    seed.dispose();

    // New session: syncMetadata arrives BEFORE hydrate() finishes, marking deletedDoc as soft-deleted.
    const index = createWorkspaceDocumentSearchIndex({ workspaceId: "ws-del", persistence });
    index.syncMetadata([activeDoc, { ...deletedDoc, deletedAt: 5_000 }]);

    // Path 1: upsertBody with explicit metadata.title (e.g. editor cleanup or sigo-collab-docs scan) must NOT resurrect it.
    index.upsertBody(deletedDoc.id, "Secret draft content phoenix", {
      title: deletedDoc.title,
      shortId: deletedDoc.shortId,
    });
    expect(index.search("Secret")).toEqual([]);
    expect(index.search("phoenix")).toEqual([]);

    // Path 2: delayed hydrate() loading stale IDB snapshot must prune deletedDoc rather than resurrecting it.
    await index.hydrate();
    expect(index.search("Secret")).toEqual([]);
    expect(index.search("phoenix")).toEqual([]);
    expect(index.search("alpha").map((h) => h.documentId)).toEqual([activeDoc.id]);

    // Path 3: removeDocument() also blocks subsequent upsertBody until restored by syncMetadata.
    index.removeDocument(activeDoc.id);
    index.upsertBody(activeDoc.id, "Active runbook content alpha", { title: activeDoc.title });
    expect(index.search("alpha")).toEqual([]);

    // Restoring deletedDoc in syncMetadata makes it searchable again and accepts subsequent body updates.
    index.syncMetadata([activeDoc, deletedDoc]);
    index.upsertBody(deletedDoc.id, "Restored phoenix content");
    expect(index.search("phoenix").map((h) => h.documentId)).toEqual([deletedDoc.id]);

    index.dispose();
  });
});
