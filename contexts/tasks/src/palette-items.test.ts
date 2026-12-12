import { authorizeOwners, rankPaletteItems } from "@sigo/commands";
import { describe, expect, it } from "vitest";

import type { TaskRow } from "./contract.ts";
import { taskPaletteItems } from "./palette-items.ts";

function task(id: string, identifier: string, title: string, description = ""): TaskRow {
  return {
    id,
    number: Number(identifier.split("-")[1]),
    identifier,
    title,
    statusId: "status_planned",
    priority: "none",
    ownerId: null,
    dueDate: null,
    descriptionMarkdown: description,
    descriptionSource: "client",
    projectId: null,
    parentTaskId: null,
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
