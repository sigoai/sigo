import { describe, expect, it } from "vitest";

import {
  documentPaletteItems,
  documentSearchPaletteItems,
  OPEN_DOCUMENT_COMMAND,
} from "./contract.ts";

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

  it("projects full-text Document search hits with snippet subtitles and fallback tiers", () => {
    const items = documentSearchPaletteItems(
      [
        {
          workspaceId: "ws-pay",
          documentId: PARENT,
          shortId: "6f0cb1b6d001",
          title: "Runbooks",
          parentTitle: null,
          snippet: "…中文词语检索支持离线搜索…",
          matchedIn: "body",
          score: 7.5,
        },
        {
          workspaceId: "ws-ops",
          documentId: CHILD,
          shortId: "6f0cb1b6d002",
          title: "Incident Guide",
          parentTitle: "Ops Root",
          snippet: null,
          matchedIn: "title",
          score: 12.0,
        },
      ],
      (workspaceId) => (workspaceId === "ws-pay" ? "Payments" : "Ops"),
    );

    expect(items).toEqual([
      {
        ref: { kind: "document", workspaceId: "ws-pay", documentId: PARENT },
        title: "Runbooks",
        subtitle: "Payments · …中文词语检索支持离线搜索…",
        searchTerms: [],
        fallbackMatch: { tier: "fuzzy", score: 7.5 },
        primaryCommand: OPEN_DOCUMENT_COMMAND,
        enterable: false,
      },
      {
        ref: { kind: "document", workspaceId: "ws-ops", documentId: CHILD },
        title: "Incident Guide",
        subtitle: "Ops · Ops Root",
        searchTerms: [],
        fallbackMatch: { tier: "word-initial", score: 12.0 },
        primaryCommand: OPEN_DOCUMENT_COMMAND,
        enterable: false,
      },
    ]);
  });
});
