import {
  listSchemaObjects,
  openNodeSqliteStore,
  runNamespaceMigrations,
  type NamespaceMigrationSet,
} from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { describe, expect, it } from "vitest";

import {
  CREATE_DOCUMENT_MUTATION,
  SEARCH_DOCUMENTS_QUERY,
  createDocumentId,
  searchDocumentsResultSchema,
} from "../contract.ts";
import { searchDocumentsAcrossWorkspaces } from "../server.ts";
import { createWorkspaceDocumentsModule } from "./workspace-documents.ts";

describe("server FTS5 document_search (migration v5 + documents.search)", () => {
  it("backfills pre-existing v4 Documents on migration v5 with Intl.Segmenter tokens", async () => {
    const store = openNodeSqliteStore(":memory:");
    try {
      const documentsModule = createWorkspaceDocumentsModule();
      const { migrations } = documentsModule;
      if (!migrations || !("migrations" in migrations))
        throw new Error("Expected documents migrations");
      const upToV4: NamespaceMigrationSet = {
        ...migrations,
        migrations: migrations.migrations.filter(({ version }) => version <= 4),
      };
      runNamespaceMigrations(store, [upToV4]);

      const legacyId = createDocumentId(1_765_700_000_000);
      store.run(
        `INSERT INTO documents (
           id, short_id, parent_id, sort_key, project_id, title, icon,
           created_by, last_edited_by, last_edited_at,
           deleted_at, deleted_by, deleted_by_name, delete_root_id,
           created_at, updated_at
         ) VALUES (?, ?, NULL, 'a000001', NULL, '历史文档', NULL, NULL, NULL, 100, NULL, NULL, NULL, NULL, 100, 100)`,
        legacyId,
        legacyId.replaceAll("-", "").slice(-12),
      );
      store.run(
        `INSERT INTO document_contents (
           document_id, markdown, plain_text, block_count, word_count, revision_number, updated_at
         ) VALUES (?, '支持中文词语检索和日本語テキスト', '支持中文词语检索和日本語テキスト', 1, 1, 0, 100)`,
        legacyId,
      );

      const kernel = new WorkspaceStoreKernel({
        verifyOutgoing: true,
        store,
        modules: [documentsModule],
      });
      await kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-1",
          workspaceKey: "DOC",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "owner", role: "owner" }],
        },
        { init: true },
      );

      const objects = listSchemaObjects(store).map(({ name }) => name);
      expect(objects).toEqual(
        expect.arrayContaining(["document_search", "document_search_on_purge"]),
      );

      const zhResult = searchDocumentsResultSchema.parse(
        await kernel.query({
          accountId: "owner",
          type: SEARCH_DOCUMENTS_QUERY,
          payload: { query: "中文词语", limit: 10 },
        }),
      );
      expect(zhResult.hits).toHaveLength(1);
      expect(zhResult.hits[0]).toMatchObject({
        documentId: legacyId,
        title: "历史文档",
        matchedIn: "body",
      });
      expect(zhResult.hits[0]?.snippet).toContain("支持中文词语检索");
      expect(zhResult.hits[0]?.snippet).not.toContain("中文 词语");
    } finally {
      store.close();
    }
  });

  it("indexes on create & BodySettled, matches CJK words & English prefixes, ranks title above body, and excludes deleted docs", async () => {
    const store = openNodeSqliteStore(":memory:");
    let now = 1_765_700_000_000;
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      now: () => now,
      modules: [createWorkspaceDocumentsModule()],
    });

    const mutate = (type: string, payload: unknown) =>
      kernel.executeMutation({
        accountId: "owner",
        mutationId: crypto.randomUUID(),
        type,
        payload,
      });

    const search = async (query: string) =>
      searchDocumentsResultSchema.parse(
        await kernel.query({
          accountId: "owner",
          type: SEARCH_DOCUMENTS_QUERY,
          payload: { query, limit: 20 },
        }),
      );

    try {
      await kernel.applyRosterSnapshot({
        workspaceId: "ws-1",
        workspaceKey: "DOC",
        rosterVersion: 1,
        deletedAt: null,
        members: [{ accountId: "owner", role: "owner" }],
      });

      const docBodyOnlyId = createDocumentId(now);
      const docTitleMatchId = createDocumentId(now + 1);
      const childId = createDocumentId(now + 2);

      await mutate(CREATE_DOCUMENT_MUTATION, { id: docBodyOnlyId, title: "Architecture Spec" });
      await mutate(CREATE_DOCUMENT_MUTATION, { id: docTitleMatchId, title: "TypeScript Guide" });
      await mutate(CREATE_DOCUMENT_MUTATION, {
        id: childId,
        title: "Japanese Notes",
        parentId: docBodyOnlyId,
      });

      // Immediately searchable by initial title before BodySettled.
      const initialTitleHits = await search("types");
      expect(initialTitleHits.hits.map((h) => h.documentId)).toEqual([docTitleMatchId]);
      expect(initialTitleHits.hits[0]?.matchedIn).toBe("title");

      // BodySettled updates body text (even if title/metadata do not change).
      now += 1000;
      await kernel.applyEntityBodySnapshot({
        entityId: docBodyOnlyId,
        entityType: "document",
        bodyKind: "body",
        title: "Architecture Spec",
        markdown: "我们采用全栈架构设计来实现中文词语检索与 TypeScript 前缀搜索。",
        plainText: "我们采用全栈架构设计来实现中文词语检索与 TypeScript 前缀搜索。",
        blockCount: 1,
        wordCount: 5,
        lastEditedBy: "owner",
        lastEditedAt: now,
      });

      await kernel.applyEntityBodySnapshot({
        entityId: childId,
        entityType: "document",
        bodyKind: "body",
        title: "Japanese Notes",
        markdown: "日本語テキストの全文検索とデータベース同期を検証する。",
        plainText: "日本語テキストの全文検索とデータベース同期を検証する。",
        blockCount: 1,
        wordCount: 3,
        lastEditedBy: "owner",
        lastEditedAt: now,
      });

      // English prefix matches both docs; title match ranks above body match.
      const enPrefix = await search("types");
      expect(enPrefix.hits.map((h) => h.documentId)).toEqual([docTitleMatchId, docBodyOnlyId]);
      expect(enPrefix.hits[0]?.matchedIn).toBe("title");
      expect(enPrefix.hits[1]?.matchedIn).toBe("body");
      expect(enPrefix.hits[1]?.snippet).toContain("TypeScript");

      // Chinese word search in body returns clean raw snippet.
      const zhHits = await search("中文词语");
      expect(zhHits.hits).toHaveLength(1);
      expect(zhHits.hits[0]).toMatchObject({
        documentId: docBodyOnlyId,
        matchedIn: "body",
      });
      expect(zhHits.hits[0]?.snippet).toContain("中文词语检索");

      // Japanese word & katakana prefix search in child body includes parentTitle.
      const jaHits = await search("データベース");
      expect(jaHits.hits).toHaveLength(1);
      expect(jaHits.hits[0]).toMatchObject({
        documentId: childId,
        parentTitle: "Architecture Spec",
        matchedIn: "body",
      });
      expect(jaHits.hits[0]?.snippet).toContain("データベース同期");

      const jaPrefixHits = await search("データ");
      expect(jaPrefixHits.hits.map((h) => h.documentId)).toEqual([childId]);

      // FTS5 reserved operators and punctuation never throw syntax errors.
      const safeOpHits = await search("AND NOT (foo:bar)");
      expect(safeOpHits.hits).toEqual([]);

      // Soft-deleted Document is immediately excluded from search results.
      store.run("UPDATE documents SET deleted_at = ? WHERE id = ?", now + 500, docBodyOnlyId);
      expect((await search("中文词语")).hits).toEqual([]);

      // Restoring the Document re-includes it with segmented CJK tokens intact.
      store.run("UPDATE documents SET deleted_at = NULL WHERE id = ?", docBodyOnlyId);
      expect((await search("中文词语")).hits.map((h) => h.documentId)).toEqual([docBodyOnlyId]);

      // Permanent purge removes the document_search row via trigger.
      store.run("DELETE FROM documents WHERE id = ?", docBodyOnlyId);
      const remaining = store.all(
        "SELECT document_id FROM document_search WHERE document_id = ?",
        docBodyOnlyId,
      );
      expect(remaining).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("fans out Document search across Workspaces, respects preferred order, drops revoked memberships, and marks incomplete", async () => {
    const doc1 = createDocumentId(1_765_700_000_001);
    const doc2 = createDocumentId(1_765_700_000_002);
    const doc3 = createDocumentId(1_765_700_000_003);
    const queried: string[] = [];

    const response = await searchDocumentsAcrossWorkspaces({
      workspaces: [
        { id: "ws-old", rosterVersion: 1, joinedAt: 10 },
        { id: "ws-pref", rosterVersion: 2, joinedAt: 5 },
        { id: "ws-revoked", rosterVersion: 1, joinedAt: 20 },
        { id: "ws-skipped", rosterVersion: 1, joinedAt: 1 },
      ],
      preferredWorkspaceIds: ["ws-pref"],
      query: "中文",
      workspaceLimit: 3,
      timeoutMs: 200,
      searchWorkspace: async (ws) => {
        queried.push(ws.id);
        if (ws.id === "ws-pref") {
          return {
            hits: [
              {
                documentId: doc1,
                shortId: doc1.replaceAll("-", "").slice(-12),
                title: "Preferred Body Hit",
                parentTitle: null,
                snippet: "中文词语",
                matchedIn: "body",
                score: 3,
              },
            ],
          };
        }
        if (ws.id === "ws-revoked") {
          return {
            hits: [
              {
                documentId: doc2,
                shortId: doc2.replaceAll("-", "").slice(-12),
                title: "Revoked Hit",
                parentTitle: null,
                snippet: "中文",
                matchedIn: "title",
                score: 99,
              },
            ],
          };
        }
        return {
          hits: [
            {
              documentId: doc3,
              shortId: doc3.replaceAll("-", "").slice(-12),
              title: "中文标题",
              parentTitle: null,
              snippet: null,
              matchedIn: "title",
              score: 5,
            },
          ],
        };
      },
      currentMemberships: async () => new Set(["ws-pref", "ws-old"]),
    });

    // Preferred first, then most recently joined up to workspaceLimit=3.
    expect(queried).toEqual(["ws-pref", "ws-revoked", "ws-old"]);
    // Revoked Workspace hits dropped; title match ranks ahead of body match; incomplete because ws-skipped exceeded limit.
    expect(response.incomplete).toBe(true);
    expect(response.hits.map((h) => [h.workspaceId, h.documentId])).toEqual([
      ["ws-old", doc3],
      ["ws-pref", doc1],
    ]);
  });
});
