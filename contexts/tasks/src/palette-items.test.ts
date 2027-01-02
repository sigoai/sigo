import { authorizeOwners, rankPaletteItems } from "@sigo/commands";
import { describe, expect, it } from "vitest";

import { buildTaskLabelIndex, type TaskLabelRow, type TaskRow } from "./contract.ts";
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

function label(id: string, name: string, mergedIntoId: string | null = null): TaskLabelRow {
  return {
    id,
    name,
    nameKey: name.toLowerCase(),
    description: null,
    color: "label-blue",
    groupId: null,
    mergedIntoId,
    archivedAt: null,
    deletedAt: null,
    createdBy: "acc-1",
    updatedBy: "acc-1",
    createdAt: 1,
    updatedAt: 1,
  };
}
const labels = buildTaskLabelIndex([label("defect", "Defect", "bug"), label("bug", "Bug")]);

function search(query: string, tasks: readonly TaskRow[]) {
  const items = taskPaletteItems({
    workspaceId: "ws-1",
    workspaceName: "Sigo",
    tasks,
    statusName: () => "Todo",
    labels,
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
      statusName: () => "Todo",
      labels,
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

  it("match every word in any order, and never scattered letters", () => {
    const telegram = task("t-3", "PAY-50", "Telegram 机器人发送图片失败");
    expect(search("telegram 图片", [telegram])).toHaveLength(1);
    expect(search("图片 50", [telegram])).toHaveLength(1);
    expect(search("telegram 视频", [telegram])).toEqual([]);
    expect(search("tgrm", [telegram])).toEqual([]);
  });

  it("match by the name of a label, also of one that was merged into it", () => {
    const [first, second] = tasks;
    if (!first || !second) throw new Error("Expected two Tasks");
    const rows = [{ ...first, labelIds: ["defect"] }, second];
    expect(search("bug", rows)).toEqual(["PAY-41 Fix Safari pay click"]);
    expect(search("41 bug", rows)).toEqual(["PAY-41 Fix Safari pay click"]);
    expect(search("defect", rows)).toEqual([]);
  });

  it("leave out deleted Tasks and Tasks of Workspaces the account left", () => {
    const deleted = { ...task("t-4", "PAY-60", "Safari crash"), deletedAt: 5 };
    expect(search("safari", [deleted])).toEqual([]);
    const items = taskPaletteItems({
      workspaceId: "ws-old",
      workspaceName: "Old",
      tasks,
      statusName: () => undefined,
      labels,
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
          labels: [{ name: "Security", color: "label-red" }],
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
        wordMatch: { labels: [{ name: "Security", color: "label-red" }] },
        primaryCommand: "open-task",
        enterable: false,
      },
      {
        ref: { kind: "task", workspaceId: "ws-gone", taskId: "t8" },
        title: "OLD-8 Old",
        searchTerms: [],
        wordMatch: { labels: [] },
        primaryCommand: "open-task",
        enterable: false,
      },
    ]);
  });
});
