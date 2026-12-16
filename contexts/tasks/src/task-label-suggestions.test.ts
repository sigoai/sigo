import { describe, expect, it } from "vitest";

import { suggestTaskLabelIds } from "./contract.ts";

describe("local Task label suggestions", () => {
  const labels = [
    {
      id: "checkout",
      name: "Checkout",
      nameKey: "checkout",
      archivedAt: null,
      deletedAt: null,
      mergedIntoId: null,
    },
    {
      id: "safari",
      name: "Safari",
      nameKey: "safari",
      archivedAt: null,
      deletedAt: null,
      mergedIntoId: null,
    },
    {
      id: "triage",
      name: "Triage",
      nameKey: "triage",
      archivedAt: 1,
      deletedAt: null,
      mergedIntoId: null,
    },
    {
      id: "deleted",
      name: "Pay",
      nameKey: "pay",
      archivedAt: null,
      deletedAt: 1,
      mergedIntoId: null,
    },
    {
      id: "copy",
      name: "Copy",
      nameKey: "copy",
      archivedAt: null,
      deletedAt: null,
      mergedIntoId: null,
    },
  ];
  const tasks = [
    {
      id: "parent",
      title: "Update wording",
      projectId: "pay",
      deletedAt: null,
      labelIds: ["copy"],
    },
    {
      id: "similar",
      title: "Fix Safari pay button",
      projectId: "pay",
      deletedAt: null,
      labelIds: ["checkout", "safari", "triage", "deleted"],
    },
  ];

  it("uses title, similar Tasks and the parent without suggesting retired or selected labels", () => {
    expect(
      suggestTaskLabelIds(labels, tasks, {
        title: "Fix Safari pay click",
        projectId: "pay",
        parentId: "parent",
      }),
    ).toEqual(["safari", "copy", "checkout"]);
    expect(
      suggestTaskLabelIds(labels, tasks, {
        title: "Fix Safari pay click",
        projectId: "pay",
        parentId: "parent",
        selectedIds: ["safari"],
      }),
    ).toEqual(["copy", "checkout"]);
    expect(
      suggestTaskLabelIds(labels, tasks, {
        title: "Fix the vendor review",
      }),
    ).toEqual([]);
  });

  it("counts a merge source and target on the same peer as one vote", () => {
    const vocabulary = [
      ...labels,
      {
        id: "old",
        name: "Checkouts",
        nameKey: "checkouts",
        archivedAt: null,
        deletedAt: null,
        mergedIntoId: "checkout",
      },
    ];
    const peer = {
      id: "peer",
      title: "Adjust currencies",
      projectId: "pay",
      deletedAt: null,
      labelIds: ["old", "checkout"],
    };
    const context = { title: "Audit invoice policy", projectId: "pay" };
    expect(suggestTaskLabelIds(vocabulary, [peer], context)).toEqual([]);
    expect(
      suggestTaskLabelIds(vocabulary, [peer, { ...peer, id: "other", labelIds: ["old"] }], context),
    ).toEqual(["checkout"]);
  });

  it("requires repeated evidence for a Project-only suggestion", () => {
    const context = { title: "Audit invoice policy", projectId: "pay" };
    expect(suggestTaskLabelIds(labels, tasks, context)).toEqual([]);
    expect(
      suggestTaskLabelIds(
        labels,
        [
          ...tasks,
          {
            id: "another",
            title: "Adjust currencies",
            projectId: "pay",
            deletedAt: null,
            labelIds: ["checkout"],
          },
        ],
        context,
      ),
    ).toEqual(["checkout"]);
  });
});
