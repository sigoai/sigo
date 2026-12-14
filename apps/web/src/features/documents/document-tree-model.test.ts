import { createDocumentId, createWorkspaceDocumentListItem } from "@sigo/documents/contract";
import { describe, expect, it } from "vitest";

import {
  buildDocumentTree,
  displayDocumentTitle,
  documentAncestorIds,
  documentBreadcrumb,
} from "./document-tree-model.ts";

describe("Document tree model", () => {
  it("orders siblings by sortKey, hides collapsed descendants, and expands ancestors cleanly", () => {
    const rootA = createWorkspaceDocumentListItem(
      { id: createDocumentId(100), title: "Payments", sortKey: "aV" },
      100,
    );
    const rootB = createWorkspaceDocumentListItem(
      { id: createDocumentId(101), title: "Getting started", sortKey: "aA" },
      101,
    );
    const child = createWorkspaceDocumentListItem(
      { id: createDocumentId(102), title: "Checkout runbook", parentId: rootA.id, sortKey: "aM" },
      102,
    );
    const grandchild = createWorkspaceDocumentListItem(
      { id: createDocumentId(103), title: "Safari drill notes", parentId: child.id, sortKey: "aM" },
      103,
    );
    const deleted = {
      ...createWorkspaceDocumentListItem(
        { id: createDocumentId(104), title: "Deleted", sortKey: "a0" },
        104,
      ),
      deletedAt: 200,
    };

    const docs = [rootA, rootB, child, grandchild, deleted];

    const collapsed = buildDocumentTree(docs, new Set());
    expect(collapsed.map((n) => [n.document.title, n.level, n.hasChildren, n.expanded])).toEqual([
      ["Getting started", 1, false, false],
      ["Payments", 1, true, false],
    ]);

    const ancestors = documentAncestorIds(docs, grandchild.id);
    expect(ancestors).toEqual([rootA.id, child.id]);

    const expanded = buildDocumentTree(docs, new Set(ancestors));
    expect(expanded.map((n) => [n.document.title, n.level, n.expanded])).toEqual([
      ["Getting started", 1, false],
      ["Payments", 1, true],
      ["Checkout runbook", 2, true],
      ["Safari drill notes", 3, false],
    ]);

    expect(documentBreadcrumb(docs, grandchild.id).map((d) => d.title)).toEqual([
      "Payments",
      "Checkout runbook",
      "Safari drill notes",
    ]);
    expect(displayDocumentTitle("   ")).toBe("Untitled");
  });
});
