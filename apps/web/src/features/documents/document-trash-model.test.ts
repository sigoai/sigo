import { createWorkspaceDocumentListItem, createDocumentId } from "@sigo/documents/contract";
import { describe, expect, it } from "vitest";

import {
  buildDocumentTrashItems,
  formatDeleteUndoToastMessage,
  formatRestoreTopLevelNotice,
  formatTrashMetaLine,
  formatTrashWhoCanRestore,
} from "./document-trash-model.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

describe("document-trash-model", () => {
  it("groups top-level Deleted Documents with nested counts, permissions, and exact board copy", () => {
    const now = 1_765_700_000_000;
    const rootA = createDocumentId(now);
    const childA1 = createDocumentId(now);
    const childA2 = createDocumentId(now);
    const rootB = createDocumentId(now);

    const docs = [
      {
        ...createWorkspaceDocumentListItem({ id: rootA, title: "Q4 launch" }, now, "mei"),
        deletedAt: now - 2 * HOUR_MS,
        deletedBy: "mei",
        deletedByName: "Mei",
        deleteRootId: rootA,
      },
      {
        ...createWorkspaceDocumentListItem(
          { id: childA1, title: "Child 1", parentId: rootA },
          now,
          "mei",
        ),
        deletedAt: now - 2 * HOUR_MS,
        deletedBy: "mei",
        deletedByName: "Mei",
        deleteRootId: rootA,
      },
      {
        ...createWorkspaceDocumentListItem(
          { id: childA2, title: "Child 2", parentId: rootA },
          now,
          "mei",
        ),
        deletedAt: now - 2 * HOUR_MS,
        deletedBy: "mei",
        deletedByName: "Mei",
        deleteRootId: rootA,
      },
      {
        ...createWorkspaceDocumentListItem({ id: rootB, title: "Vendor contacts" }, now, "leen"),
        deletedAt: now - 6 * DAY_MS,
        deletedBy: "leen",
        deletedByName: "Leen",
        deleteRootId: rootB,
      },
    ];

    const forMei = buildDocumentTrashItems(docs, {
      currentAccountId: "mei",
      role: "member",
      now,
    });
    expect(forMei).toHaveLength(2);
    expect(forMei[0]).toMatchObject({
      document: { id: rootA, title: "Q4 launch" },
      nestedCount: 2,
      daysRemaining: 30,
      canRestore: true,
    });
    expect(forMei[1]).toMatchObject({
      document: { id: rootB, title: "Vendor contacts" },
      nestedCount: 0,
      daysRemaining: 24,
      canRestore: false,
    });

    expect(
      formatTrashMetaLine({
        nestedCount: 3,
        deletedBy: "mei",
        deletedByName: "Mei",
        deletedAt: now - 2 * HOUR_MS,
        daysRemaining: 30,
        currentAccountId: "mei",
        members: [],
        now,
      }),
    ).toBe("With 3 nested Documents · deleted by you, 2h ago · 30 days left");

    expect(
      formatTrashMetaLine({
        nestedCount: 0,
        deletedBy: "leen",
        deletedByName: "Leen",
        deletedAt: now - 6 * DAY_MS,
        daysRemaining: 24,
        currentAccountId: "mei",
        members: [],
        now,
      }),
    ).toBe("Deleted by Leen, 6 days ago · 24 days left");

    expect(
      formatTrashWhoCanRestore({
        deletedBy: "leen",
        deletedByName: "Leen",
        members: [],
      }),
    ).toBe("Leen or the Owner can restore");

    expect(formatDeleteUndoToastMessage("Q4 launch", 0)).toBe('Deleted "Q4 launch"');
    expect(formatDeleteUndoToastMessage("Q4 launch", 1)).toBe(
      'Deleted "Q4 launch" (and 1 nested Document)',
    );
    expect(formatDeleteUndoToastMessage("Q4 launch", 3)).toBe(
      'Deleted "Q4 launch" (and 3 nested Documents)',
    );

    expect(formatRestoreTopLevelNotice("Release checklist", "Q4 launch")).toBe(
      "Release checklist is back at the top level. Its former parent, Q4 launch, was deleted.",
    );
    expect(formatRestoreTopLevelNotice("Release checklist", null)).toBe(
      "Release checklist is back at the top level. Its former parent was deleted.",
    );
  });
});
