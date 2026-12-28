import { authorizeOwners, rankPaletteItems } from "@sigo/commands";
import { describe, expect, it } from "vitest";

import type { TaskRow } from "./contract.ts";
import { taskPaletteItems, taskSearchPaletteItems } from "./palette-items.ts";

function task(id: string, identifier: string, title: string, description = ""): TaskRow {
  return {
    id,
    number: Number(identifier.split("-")[1]),
    identifier,
    title,
    statusId: "status_planned",
    priority: "none",
    assignee: null,
    dueDate: null,
    descriptionMarkdown: description,
    descriptionSource: "client",
    projectId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey: "aV",
    createdBy: "acc-1",
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    deletedBy: null,
  };
}

function search(query: string, tasks: readonly TaskRow[]) {
  const items = taskPaletteItems({
    workspaceId: "ws-1",
    workspaceName: "Sigo",
    tasks,
    statusName: () => "Planned",
  });
  return rankPaletteItems(items, {
    query,
    now: 0,
    isOwnerAuthorized: authorizeOwners({ environmentIds: [], workspaceIds: ["ws-1"] }),
  }).map(({ item }) => item.title);
}

describe("Task Palette items", () => {
  const tasks = [
    task("t-1", "PAY-41", "Fix Safari pay click", "Customers cannot complete payment."),
    task("t-2", "PAY-45", "Apple Pay sheet fallback", "Repro mentions idempotency keys."),
  ];

  it("match by identifier and title", () => {
    expect(search("PAY-45", tasks)).toEqual(["PAY-45 Apple Pay sheet fallback"]);
    expect(search("safari", tasks)).toEqual(["PAY-41 Fix Safari pay click"]);
  });

  it("shows a live parent's title on its sub-task without changing how it matches", () => {
    const [parent, child] = tasks;
    if (!parent || !child) throw new Error("Expected two Tasks");
    const rows = [parent, { ...child, parentTaskId: parent.id }];
    const items = taskPaletteItems({
      workspaceId: "ws-1",
      workspaceName: "Payments",
      tasks: rows,
      statusName: () => "Planned",
    });
    expect(items[1]?.accessories?.parent).toEqual({
      title: "Fix Safari pay click",
      identifier: "PAY-41",
    });
    expect(search("safari", rows)).toEqual(["PAY-41 Fix Safari pay click"]);
  });

  it("never match a word that appears only in the description", () => {
    expect(search("idempotency", tasks)).toEqual([]);
  });

  it("match Chinese titles by substring", () => {
    expect(search("支付", [task("t-3", "PAY-50", "修复支付回调")])).toEqual([
      "PAY-50 修复支付回调",
    ]);
  });

  it("leave out deleted Tasks and Tasks of Workspaces the account left", () => {
    const deleted = { ...task("t-4", "PAY-60", "Safari crash"), deletedAt: 5 };
    expect(search("safari", [deleted])).toEqual([]);
    const items = taskPaletteItems({
      workspaceId: "ws-old",
      workspaceName: "Old",
      tasks,
      statusName: () => undefined,
    });
    expect(
      rankPaletteItems(items, {
        query: "safari",
        now: 0,
        isOwnerAuthorized: authorizeOwners({ environmentIds: [], workspaceIds: ["ws-1"] }),
      }),
    ).toEqual([]);
  });
});

describe("taskSearchPaletteItems", () => {
  it("projects remote search hits like local Task items, without status or description", () => {
    const items = taskSearchPaletteItems(
      [
        {
          workspaceId: "ws-2",
          taskId: "t7",
          number: 7,
          identifier: "OPS-7",
          title: "Rotate keys",
          parent: { title: "Audit access", identifier: "OPS-3" },
        },
        { workspaceId: "ws-gone", taskId: "t8", number: 8, identifier: "OLD-8", title: "Old" },
      ],
      (workspaceId) => (workspaceId === "ws-2" ? "Ops" : undefined),
    );
    expect(items).toEqual([
      {
        ref: { kind: "task", workspaceId: "ws-2", taskId: "t7" },
        title: "OPS-7 Rotate keys",
        subtitle: "Ops",
        accessories: { parent: { title: "Audit access", identifier: "OPS-3" } },
        searchTerms: [],
        primaryCommand: "open-task",
        enterable: false,
      },
      {
        ref: { kind: "task", workspaceId: "ws-gone", taskId: "t8" },
        title: "OLD-8 Old",
        searchTerms: [],
        primaryCommand: "open-task",
        enterable: false,
      },
    ]);
  });
});
