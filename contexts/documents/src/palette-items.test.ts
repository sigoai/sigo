import { describe, expect, it } from "vitest";

import { documentPaletteItems, OPEN_DOCUMENT_COMMAND } from "./contract.ts";

const PARENT = "7b0c1a52-0d0a-4c64-9a52-6f0cb1b6d001";
const CHILD = "7b0c1a52-0d0a-4c64-9a52-6f0cb1b6d002";

describe("Document Palette items (ADR-0065, ADR-0069)", () => {
  it("lists Document titles with their Workspace and parent Document", () => {
    const items = documentPaletteItems({
      workspaceId: "ws-pay",
      workspaceName: "Payments",
      documents: [
        { id: PARENT, title: "Runbooks", parentId: null, deletedAt: null },
        { id: CHILD, title: "Refund outage", parentId: PARENT, deletedAt: null },
      ],
    });
    expect(items.map(({ title, subtitle }) => [title, subtitle])).toEqual([
      ["Runbooks", "Payments"],
      ["Refund outage", "Payments · Runbooks"],
    ]);
    expect(items[1]).toMatchObject({
      ref: { kind: "document", workspaceId: "ws-pay", documentId: CHILD },
      primaryCommand: OPEN_DOCUMENT_COMMAND,
    });
  });

  it("skips Documents with an empty title instead of listing a blank row", () => {
    expect(
      documentPaletteItems({
        workspaceId: "ws-pay",
        workspaceName: "Payments",
        documents: [{ id: PARENT, title: "  ", parentId: null, deletedAt: null }],
      }),
    ).toEqual([]);
  });
});
