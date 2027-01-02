import type { PaletteItem } from "@sigo/commands";
import { describe, expect, test } from "vitest";

import { clampPaletteSearchLimit, searchDesktopPaletteItems } from "./desktop-palette-search.ts";

const ACME = { name: "Acme", address: "acme" };

function taskItem(taskId: string, title: string): PaletteItem {
  return {
    ref: { kind: "task", workspaceId: "ws-1", taskId },
    title,
    subtitle: "Acme · In progress",
    searchTerms: [],
    primaryCommand: "open-task",
    enterable: false,
  };
}

function documentItem(documentId: string, title: string): PaletteItem {
  return {
    ref: { kind: "document", workspaceId: "ws-1", documentId },
    title,
    searchTerms: [],
    primaryCommand: "open-document",
    enterable: false,
  };
}

function projectItem(projectId: string, title: string): PaletteItem {
  return {
    ref: { kind: "project", workspaceId: "ws-1", projectId },
    title,
    subtitle: "Acme · In progress",
    searchTerms: ["Ship the checkout"],
    primaryCommand: "open-project",
    enterable: false,
  };
}

const workspaceRow: PaletteItem = {
  ref: { kind: "workspace", workspaceId: "ws-1" },
  title: "Acme roadmap workspace",
  searchTerms: [],
  primaryCommand: "open-workspace",
  enterable: true,
};

describe("searchDesktopPaletteItems", () => {
  test("returns matching Tasks, Documents, and Explainers with Web routes", () => {
    const items = searchDesktopPaletteItems("roadmap", 20, {
      taskItems: [taskItem("t-1", "SIGO-1 Roadmap review"), taskItem("t-2", "SIGO-2 Unrelated")],
      workspaceItems: [workspaceRow, documentItem("d-1", "Roadmap 2027")],
      explainers: [{ id: "e-1", title: "Roadmap explainer" }],
      workspace: ACME,
      taskRouteKey: (taskId) => (taskId === "t-1" ? "SIGO-1" : undefined),
    });

    expect(items).toEqual([
      {
        kind: "task",
        id: "t-1",
        title: "SIGO-1 Roadmap review",
        subtitle: "Acme · In progress",
        route: "/acme/tasks/SIGO-1",
        workspaceId: "ws-1",
        workspaceName: "Acme",
      },
      {
        kind: "document",
        id: "d-1",
        title: "Roadmap 2027",
        subtitle: "Document",
        route: "/acme/documents/d-1",
        workspaceId: "ws-1",
        workspaceName: "Acme",
      },
      {
        kind: "explainer",
        id: "e-1",
        title: "Roadmap explainer",
        subtitle: "Explainer",
        route: "/explainers/e-1",
      },
    ]);
  });

  test("returns the Projects of the open Workspace with the links their pages use", () => {
    const items = searchDesktopPaletteItems("checkout", 20, {
      taskItems: [],
      workspaceItems: [
        workspaceRow,
        projectItem("p-1", "Payments"),
        projectItem("p-2", "Checkout"),
        documentItem("d-1", "Checkout brief"),
      ],
      explainers: [],
      workspace: ACME,
      linkReference: (ref) =>
        ref.kind === "project" && ref.projectId === "p-1"
          ? "payments-0123456789ab"
          : ref.kind === "document"
            ? "checkout-brief-ba9876543210"
            : undefined,
    });

    expect(items.map(({ kind, id, route }) => ({ kind, id, route }))).toEqual([
      { kind: "project", id: "p-2", route: "/acme/projects/p-2" },
      {
        kind: "document",
        id: "d-1",
        route: "/acme/documents/checkout-brief-ba9876543210",
      },
      { kind: "project", id: "p-1", route: "/acme/projects/payments-0123456789ab" },
    ]);
    expect(items[2]).toMatchObject({ title: "Payments", subtitle: "Acme · In progress" });
  });

  test("finds Tasks by every word, and by a label after all others even within the limit", () => {
    const labeled = (id: string, title: string): PaletteItem => ({
      ...taskItem(id, title),
      wordMatch: { labels: [{ name: "Telegram", color: "label-blue" }] },
    });
    const sources = {
      taskItems: [
        labeled("t-1", "SIGO-1 Refund flow"),
        labeled("t-2", "SIGO-2 Telegram \u673a\u5668\u4eba\u53d1\u9001\u56fe\u7247\u5931\u8d25"),
      ],
      workspaceItems: [documentItem("d-1", "\u56fe\u7247 in Telegram")],
      explainers: [],
      workspace: ACME,
    };
    const both = searchDesktopPaletteItems("telegram \u56fe\u7247", 8, sources);
    expect(both.map(({ id }) => id)).toEqual(["t-2", "d-1"]);

    const found = searchDesktopPaletteItems("telegram", 8, sources);
    expect(found.map(({ id, labels }) => [id, labels])).toEqual([
      ["t-2", undefined],
      ["d-1", undefined],
      ["t-1", [{ name: "Telegram", color: "label-blue" }]],
    ]);
    expect(searchDesktopPaletteItems("telegram", 1, sources).map(({ id }) => id)).toEqual(["t-2"]);
  });

  test("omits Tasks and Documents gracefully when no Workspace is loaded", () => {
    const items = searchDesktopPaletteItems("", 20, {
      taskItems: [],
      workspaceItems: [],
      explainers: [{ id: "e-1", title: "Only explainer" }],
    });
    expect(items.map((item) => item.kind)).toEqual(["explainer"]);
  });

  test("merges kinds round-robin within the requested limit", () => {
    const items = searchDesktopPaletteItems("", 4, {
      taskItems: [taskItem("t-1", "A"), taskItem("t-2", "B"), taskItem("t-3", "C")],
      workspaceItems: [documentItem("d-1", "Doc")],
      explainers: [{ id: "e-1", title: "Explainer" }],
      workspace: ACME,
    });
    expect(items.map((item) => `${item.kind}:${item.id}`)).toEqual([
      "task:t-1",
      "document:d-1",
      "explainer:e-1",
      "task:t-2",
    ]);
  });

  test("falls back to the Task id route key and clamps the limit", () => {
    const [first] = searchDesktopPaletteItems("sigo-9", 0, {
      taskItems: [taskItem("t-9", "SIGO-9 Fix")],
      workspaceItems: [],
      explainers: [],
      workspace: ACME,
    });
    expect(first?.route).toBe("/acme/tasks/t-9");
    expect(clampPaletteSearchLimit(0)).toBe(20);
    expect(clampPaletteSearchLimit(500)).toBe(50);
    expect(clampPaletteSearchLimit(-3)).toBe(1);
  });
});
