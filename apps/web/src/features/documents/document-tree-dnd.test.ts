import { createDocumentId, createWorkspaceDocumentListItem } from "@sigo/documents/contract";
import { describe, expect, it } from "vitest";

import {
  computeDocumentDropTarget,
  computeDocumentMovePayload,
  computeMoveIntoParentPayload,
} from "./document-tree-dnd.ts";

describe("document-tree-dnd", () => {
  const rootAId = createDocumentId(1_000);
  const childA1Id = createDocumentId(1_001);
  const grandA1Id = createDocumentId(1_002);
  const rootBId = createDocumentId(1_003);
  const rootCId = createDocumentId(1_004);

  const docs = [
    createWorkspaceDocumentListItem({ id: rootAId, title: "A", sortKey: "a1" }, 1_000),
    createWorkspaceDocumentListItem(
      { id: childA1Id, title: "A1", parentId: rootAId, sortKey: "a1" },
      1_001,
    ),
    createWorkspaceDocumentListItem(
      { id: grandA1Id, title: "A1a", parentId: childA1Id, sortKey: "a1" },
      1_002,
    ),
    createWorkspaceDocumentListItem({ id: rootBId, title: "B", sortKey: "b1" }, 1_003),
    createWorkspaceDocumentListItem({ id: rootCId, title: "C", sortKey: "c1" }, 1_004),
  ];

  it("classifies before/inside/after zones and marks self and descendant drops invalid", () => {
    expect(computeDocumentDropTarget(docs, rootCId, rootBId, 0.1)).toEqual({
      targetId: rootBId,
      position: "before",
      invalid: false,
    });
    expect(computeDocumentDropTarget(docs, rootCId, rootBId, 0.5)).toEqual({
      targetId: rootBId,
      position: "inside",
      invalid: false,
    });
    expect(computeDocumentDropTarget(docs, rootCId, rootBId, 0.9)).toEqual({
      targetId: rootBId,
      position: "after",
      invalid: false,
    });

    // Self, direct child, and deep grandchild drops are all invalid.
    expect(computeDocumentDropTarget(docs, rootAId, rootAId, 0.5).invalid).toBe(true);
    expect(computeDocumentDropTarget(docs, rootAId, childA1Id, 0.5).invalid).toBe(true);
    expect(computeDocumentDropTarget(docs, rootAId, grandA1Id, 0.1).invalid).toBe(true);
  });

  it("computes fractional sort keys for sibling reorder, nesting, and rejects cycles", () => {
    const reorder = computeDocumentMovePayload(docs, rootCId, rootBId, "before");
    expect(reorder).not.toBeNull();
    expect(reorder?.parentId).toBeNull();
    expect(reorder!.sortKey > "a1" && reorder!.sortKey < "b1").toBe(true);

    const nest = computeDocumentMovePayload(docs, rootCId, rootAId, "inside");
    expect(nest).not.toBeNull();
    expect(nest?.parentId).toBe(rootAId);
    expect(nest!.sortKey > "a1").toBe(true);

    // Cycle moves return null.
    expect(computeDocumentMovePayload(docs, rootAId, grandA1Id, "inside")).toBeNull();
    expect(computeMoveIntoParentPayload(docs, rootAId, childA1Id)).toBeNull();

    // Promoting a nested Document to top level places it after the last root.
    const promote = computeMoveIntoParentPayload(docs, grandA1Id, null);
    expect(promote).not.toBeNull();
    expect(promote?.parentId).toBeNull();
    expect(promote!.sortKey > "c1").toBe(true);
  });
});
