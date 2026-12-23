import { openNodeSqliteStore } from "@sigo/sqlite-store";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
  UPDATE_PROJECT_MUTATION,
} from "@sigo/workspaces/contract";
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
  it("records, replaces, and filters Backlinks from Documents and Projects on BodySettled", async () => {
    const h = createHarness();
    await h.initRoster();

    const targetId = createDocumentId();
    const sourceDocId = createDocumentId();
    const projectId = crypto.randomUUID();

    await h.mutate(CREATE_DOCUMENT_MUTATION, { id: targetId, title: "Checkout runbook" });
    await h.mutate(CREATE_DOCUMENT_MUTATION, { id: sourceDocId, title: "Incident log" });
    await h.mutate(SET_DOCUMENT_ICON_MUTATION, { id: sourceDocId, icon: "book-open" });
    await h.mutate(CREATE_PROJECT_MUTATION, {
      id: projectId,
      name: "Safari checkout",
      summary: "Payments rollout",
      status: "in_progress",
    });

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

    // Settle Project brief mentioning target Document (via canonical markdown fallback too).
    await h.kernel.applyEntityBodySnapshot({
      entityType: "project",
      entityId: projectId,
      bodyKind: "brief",
      markdown: `Brief: follow [Checkout runbook](sigo://document/${targetId}) for every release.`,
    });

    const initial = listDocumentBacklinksResultSchema.parse(
      await h.query(LIST_DOCUMENT_BACKLINKS_QUERY, targetId),
    );
    expect(initial).toHaveLength(2);
    expect(initial[0]).toMatchObject({
      sourceType: "project",
      sourceId: projectId,
      title: "Safari checkout",
      projectStatus: "in_progress",
      excerpt: "Brief: follow Checkout runbook for every release.",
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

    // Live title & status update reflects immediately without re-settling.
    await h.mutate(UPDATE_PROJECT_MUTATION, {
      id: projectId,
      name: "Safari checkout v2",
      status: "completed",
    });
    const afterRename = listDocumentBacklinksResultSchema.parse(
      await h.query(LIST_DOCUMENT_BACKLINKS_QUERY, targetId),
    );
    expect(afterRename[0]).toMatchObject({
      sourceType: "project",
      title: "Safari checkout v2",
      projectStatus: "completed",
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
    expect(afterDrop.map((row) => row.sourceId)).toEqual([projectId]);
  });

  it("hides soft-deleted sources immediately, restores them immediately, and removes rows on purge", async () => {
    const h = createHarness();
    await h.initRoster();

    const targetId = createDocumentId();
    const sourceDocId = createDocumentId();
    const projectId = crypto.randomUUID();

    await h.mutate(CREATE_DOCUMENT_MUTATION, { id: targetId, title: "Checkout runbook" });
    await h.mutate(CREATE_DOCUMENT_MUTATION, { id: sourceDocId, title: "Incident log" });
    await h.mutate(CREATE_PROJECT_MUTATION, {
      id: projectId,
      name: "Safari checkout",
      summary: "Payments rollout",
      status: "in_progress",
    });

    await h.kernel.applyEntityBodySnapshot({
      entityType: "document",
      entityId: sourceDocId,
      bodyKind: "body",
      markdown: `See [Checkout runbook](sigo://document/${targetId}).`,
    });
    await h.kernel.applyEntityBodySnapshot({
      entityType: "project",
      entityId: projectId,
      bodyKind: "brief",
      markdown: `Brief links [Checkout runbook](sigo://document/${targetId}).`,
    });

    // Soft-delete mentioning Document -> hidden immediately.
    await h.mutate(DELETE_DOCUMENT_MUTATION, { id: sourceDocId });
    let rows = listDocumentBacklinksResultSchema.parse(
      await h.query(LIST_DOCUMENT_BACKLINKS_QUERY, targetId),
    );
    expect(rows.map((r) => r.sourceId)).toEqual([projectId]);

    // Soft-delete mentioning Project -> hidden immediately.
    await h.mutate(DELETE_PROJECT_MUTATION, { id: projectId });
    rows = listDocumentBacklinksResultSchema.parse(
      await h.query(LIST_DOCUMENT_BACKLINKS_QUERY, targetId),
    );
    expect(rows).toEqual([]);

    // Restore both -> reappear immediately!
    await h.mutate(RESTORE_DOCUMENT_MUTATION, { id: sourceDocId });
    await h.mutate(RESTORE_PROJECT_MUTATION, { id: projectId });
    rows = listDocumentBacklinksResultSchema.parse(
      await h.query(LIST_DOCUMENT_BACKLINKS_QUERY, targetId),
    );
    expect(rows.map((r) => r.sourceId).sort()).toEqual([projectId, sourceDocId].sort());

    // Delete & advance past 30-day restore window -> alarm purges rows completely from document_backlinks!
    await h.mutate(DELETE_DOCUMENT_MUTATION, { id: sourceDocId });
    await h.mutate(DELETE_PROJECT_MUTATION, { id: projectId });
    h.advance(DOCUMENT_RESTORE_WINDOW_MS + DAY_MS);
    await h.kernel.onAlarm();

    const remaining = h.store.all("SELECT * FROM document_backlinks");
    expect(remaining).toEqual([]);
  });
});
