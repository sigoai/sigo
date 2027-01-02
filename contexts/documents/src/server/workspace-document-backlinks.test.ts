import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { describe, expect, it } from "vitest";

import {
  CREATE_DOCUMENT_MUTATION,
  DELETE_DOCUMENT_MUTATION,
  DOCUMENT_RESTORE_WINDOW_MS,
  LIST_DOCUMENT_BACKLINKS_QUERY,
  RESTORE_DOCUMENT_MUTATION,
  SET_DOCUMENT_ICON_MUTATION,
  createDocumentId,
  listDocumentBacklinksResultSchema,
} from "../contract.ts";
import { createWorkspaceDocumentsModule } from "./workspace-documents.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

function createHarness(initialNow = 1_765_700_000_000) {
  const store = openNodeSqliteStore(":memory:");
  let now = initialNow;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [createProjectsWorkspaceModule(), createWorkspaceDocumentsModule()],
  });

  const initRoster = () =>
    kernel.applyRosterSnapshot(
      {
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [
          { accountId: "owner", role: "owner", name: "Leen" },
          { accountId: "member-a", role: "member", name: "Mei" },
          { accountId: "guest", role: "guest", name: "Visitor" },
        ],
      },
      { init: true },
    );

  const mutate = (type: string, payload: unknown, accountId = "owner") =>
    kernel.executeMutation({ accountId, mutationId: crypto.randomUUID(), type, payload });

  const query = (type: string, payload: unknown, accountId = "owner") =>
    kernel.query({ accountId, type, payload });

  return {
    store,
    kernel,
    initRoster,
    mutate,
    query,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("document_backlinks (migration v6, BodySettled writeback, soft-delete filtering, purge)", () => {
  it("records, replaces, and filters Backlinks from Documents on BodySettled", async () => {
    const h = createHarness();
    await h.initRoster();

    const targetId = createDocumentId();
    const sourceDocId = createDocumentId();
    const otherDocId = createDocumentId();

    await h.mutate(CREATE_DOCUMENT_MUTATION, { id: targetId, title: "Checkout runbook" });
    await h.mutate(CREATE_DOCUMENT_MUTATION, { id: sourceDocId, title: "Incident log" });
    await h.mutate(SET_DOCUMENT_ICON_MUTATION, { id: sourceDocId, icon: "book-open" });
    await h.mutate(CREATE_DOCUMENT_MUTATION, { id: otherDocId, title: "Safari checkout" });

    // Settle source Document with a mention of target + self-mention (self-mention must be ignored).
    await h.kernel.applyEntityBodySnapshot({
      entityType: "document",
      entityId: sourceDocId,
      bodyKind: "body",
      markdown: `Dec 9: rolled back with [Checkout runbook](sigo://document/${targetId}) in 6 minutes.`,
      mentions: [
        {
          targetKind: "document",
          targetId,
          excerpt: "Dec 9: rolled back with Checkout runbook in 6 minutes.",
        },
        {
          targetKind: "document",
          targetId: sourceDocId,
          excerpt: "Self mention should not create a backlink.",
        },
        {
          targetKind: "member",
          targetId: "member-a",
          excerpt: "Owner: @Mei",
        },
      ],
    });

    h.advance(1_000);

    // Settle a second Document mentioning target Document (via canonical markdown fallback too).
    await h.kernel.applyEntityBodySnapshot({
      entityType: "document",
      entityId: otherDocId,
      bodyKind: "body",
      markdown: `Notes: follow [Checkout runbook](sigo://document/${targetId}) for every release.`,
    });

    const initial = listDocumentBacklinksResultSchema.parse(
      await h.query(LIST_DOCUMENT_BACKLINKS_QUERY, targetId),
    );
    expect(initial).toHaveLength(2);
    expect(initial[0]).toMatchObject({
      sourceType: "document",
      sourceId: otherDocId,
      title: "Safari checkout",
      excerpt: "Notes: follow Checkout runbook for every release.",
    });
    expect(initial[1]).toMatchObject({
      sourceType: "document",
      sourceId: sourceDocId,
      title: "Incident log",
      icon: "book-open",
      excerpt: "Dec 9: rolled back with Checkout runbook in 6 minutes.",
    });

    // Guests can also read Backlinks.
    const guestRead = listDocumentBacklinksResultSchema.parse(
      await h.query(LIST_DOCUMENT_BACKLINKS_QUERY, targetId, "guest"),
    );
    expect(guestRead).toHaveLength(2);

    await h.mutate(SET_DOCUMENT_ICON_MUTATION, { id: otherDocId, icon: "book-open" });
    const afterRename = listDocumentBacklinksResultSchema.parse(
      await h.query(LIST_DOCUMENT_BACKLINKS_QUERY, targetId),
    );
    expect(afterRename[0]).toMatchObject({
      sourceType: "document",
      title: "Safari checkout",
      icon: "book-open",
    });

    // Wholesale replace on BodySettled removes dropped mentions.
    await h.kernel.applyEntityBodySnapshot({
      entityType: "document",
      entityId: sourceDocId,
      bodyKind: "body",
      markdown: "No mentions anymore.",
      mentions: [],
    });
    const afterDrop = listDocumentBacklinksResultSchema.parse(
      await h.query(LIST_DOCUMENT_BACKLINKS_QUERY, targetId),
    );
    expect(afterDrop.map((row) => row.sourceId)).toEqual([otherDocId]);
  });

  it("hides soft-deleted sources immediately, restores them immediately, and removes rows on purge", async () => {
    const h = createHarness();
    await h.initRoster();

    const targetId = createDocumentId();
    const sourceDocId = createDocumentId();
    const otherDocId = createDocumentId();

    await h.mutate(CREATE_DOCUMENT_MUTATION, { id: targetId, title: "Checkout runbook" });
    await h.mutate(CREATE_DOCUMENT_MUTATION, { id: sourceDocId, title: "Incident log" });
    await h.mutate(CREATE_DOCUMENT_MUTATION, { id: otherDocId, title: "Safari checkout" });

    await h.kernel.applyEntityBodySnapshot({
      entityType: "document",
      entityId: sourceDocId,
      bodyKind: "body",
      markdown: `See [Checkout runbook](sigo://document/${targetId}).`,
    });
    await h.kernel.applyEntityBodySnapshot({
      entityType: "document",
      entityId: otherDocId,
      bodyKind: "body",
      markdown: `Notes link [Checkout runbook](sigo://document/${targetId}).`,
    });

    // Soft-delete mentioning Document -> hidden immediately.
    await h.mutate(DELETE_DOCUMENT_MUTATION, { id: sourceDocId });
    let rows = listDocumentBacklinksResultSchema.parse(
      await h.query(LIST_DOCUMENT_BACKLINKS_QUERY, targetId),
    );
    expect(rows.map((r) => r.sourceId)).toEqual([otherDocId]);

    // Soft-delete mentioning Document -> hidden immediately.
    await h.mutate(DELETE_DOCUMENT_MUTATION, { id: otherDocId });
    rows = listDocumentBacklinksResultSchema.parse(
      await h.query(LIST_DOCUMENT_BACKLINKS_QUERY, targetId),
    );
    expect(rows).toEqual([]);

    // Restore both -> reappear immediately!
    await h.mutate(RESTORE_DOCUMENT_MUTATION, { id: sourceDocId });
    await h.mutate(RESTORE_DOCUMENT_MUTATION, { id: otherDocId });
    rows = listDocumentBacklinksResultSchema.parse(
      await h.query(LIST_DOCUMENT_BACKLINKS_QUERY, targetId),
    );
    expect(rows.map((r) => r.sourceId).sort()).toEqual([otherDocId, sourceDocId].sort());

    // Delete & advance past 30-day restore window -> alarm purges rows completely from document_backlinks!
    await h.mutate(DELETE_DOCUMENT_MUTATION, { id: sourceDocId });
    await h.mutate(DELETE_DOCUMENT_MUTATION, { id: otherDocId });
    h.advance(DOCUMENT_RESTORE_WINDOW_MS + DAY_MS);
    await h.kernel.onAlarm();

    const remaining = h.store.all("SELECT * FROM document_backlinks");
    expect(remaining).toEqual([]);
  });
});
