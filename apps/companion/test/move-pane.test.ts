import {
  applyMovePane,
  layoutEditSchema,
  layoutIds,
  versionedLayoutSchema,
  type LayoutNode,
  type MovePaneTarget,
  type MovePaneZone,
} from "@sigo/layout/contract";
import { editLayout } from "@sigo/layout/server";
import { describe, expect, test } from "vitest";

import { memoryDocuments } from "./memory-documents.ts";

const block = (
  id: string,
  terminal: string,
  extra?: Partial<LayoutNode> & Record<string, unknown>,
): LayoutNode => ({
  id,
  type: "block",
  content: { terminal },
  ...extra,
});

describe("move-pane wire schema", () => {
  const base = {
    coreId: "core",
    version: 1,
    intent: {
      kind: "move-pane",
      spaceId: "sp-1",
      tabId: "tb-1",
      paneId: "p-a",
      target: { paneId: "p-b", zone: "center" },
    },
  };

  test("accepts center, edge, and root edge targets with optional creation id", () => {
    expect(layoutEditSchema.safeParse(base).success).toBe(true);
    expect(
      layoutEditSchema.safeParse({
        ...base,
        intent: {
          ...base.intent,
          id: "11111111-1111-4111-8111-111111111111",
          target: { paneId: "p-b", zone: "left" },
        },
      }).success,
    ).toBe(true);
    expect(
      layoutEditSchema.safeParse({
        ...base,
        intent: {
          ...base.intent,
          target: { paneId: "root", zone: "top" },
        },
      }).success,
    ).toBe(true);
  });

  test("rejects invalid root+center target, invalid zone, and malformed ids", () => {
    const invalidIntents = [
      { ...base.intent, target: { paneId: "root", zone: "center" } },
      { ...base.intent, target: { paneId: "p-b", zone: "middle" } },
      { ...base.intent, target: { paneId: "", zone: "center" } },
      { ...base.intent, paneId: "" },
      { ...base.intent, id: "not-a-uuid" },
    ];
    for (const intent of invalidIntents) {
      expect({
        intent,
        accepted: layoutEditSchema.safeParse({ coreId: "core", version: 1, intent }).success,
      }).toEqual({ intent, accepted: false });
    }
  });
});

describe("applyMovePane (center swap)", () => {
  test("swaps sibling panes keeping block ids, properties, and unknown fields while leaving slot weights in place", () => {
    const root: LayoutNode = {
      id: "tb-1",
      type: "row",
      children: [
        block("p-left", "t1", {
          title: "Claude",
          size: { weight: 3, futureSize: "keep-left" } as LayoutNode["size"],
          futureBlock: "left-meta",
        }),
        block("p-right", "t2", {
          title: "Codex",
          size: { weight: 1 },
          futureBlock: "right-meta",
        }),
      ],
    };

    const result = applyMovePane(root, {
      paneId: "p-left",
      target: { paneId: "p-right", zone: "center" },
    });

    expect(result).toEqual({
      kind: "updated",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-right", "t2", {
            title: "Codex",
            size: { weight: 3, futureSize: "keep-left" } as LayoutNode["size"],
            futureBlock: "right-meta",
          }),
          block("p-left", "t1", {
            title: "Claude",
            size: { weight: 1 },
            futureBlock: "left-meta",
          }),
        ],
      },
    });
  });

  test("swaps panes across nested splits and preserves unset weight slots and unknown node types", () => {
    const unknownSibling: LayoutNode = { id: "u-1", type: "future-widget" };
    const root: LayoutNode = {
      id: "tb-1",
      type: "row",
      children: [
        block("p-left", "t1", { size: { weight: 2 } }),
        {
          id: "g-right",
          type: "column",
          size: { weight: 1 },
          children: [block("p-top", "t2"), block("p-bottom", "t3", { size: { weight: 4 } })],
        },
        unknownSibling,
      ],
    };

    const result = applyMovePane(root, {
      paneId: "p-left",
      target: { paneId: "p-top", zone: "center" },
    });

    expect(result).toEqual({
      kind: "updated",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-top", "t2", { size: { weight: 2 } }),
          {
            id: "g-right",
            type: "column",
            size: { weight: 1 },
            children: [block("p-left", "t1"), block("p-bottom", "t3", { size: { weight: 4 } })],
          },
          unknownSibling,
        ],
      },
    });
  });

  test("returns noop when dropping a pane onto its own center", () => {
    const root: LayoutNode = {
      id: "tb-1",
      type: "row",
      children: [block("p-left", "t1"), block("p-right", "t2")],
    };

    expect(
      applyMovePane(root, {
        paneId: "p-left",
        target: { paneId: "p-left", zone: "center" },
      }),
    ).toEqual({ kind: "noop" });
  });

  test("returns obsolete when source or target pane is missing or is a split group", () => {
    const root: LayoutNode = {
      id: "tb-1",
      type: "row",
      children: [
        block("p-left", "t1"),
        {
          id: "g-right",
          type: "column",
          children: [block("p-top", "t2")],
        },
      ],
    };

    expect(
      applyMovePane(root, { paneId: "p-gone", target: { paneId: "p-left", zone: "center" } }),
    ).toEqual({ kind: "obsolete" });
    expect(
      applyMovePane(root, { paneId: "p-left", target: { paneId: "p-gone", zone: "center" } }),
    ).toEqual({ kind: "obsolete" });
    expect(
      applyMovePane(root, { paneId: "p-gone", target: { paneId: "p-gone", zone: "center" } }),
    ).toEqual({ kind: "obsolete" });
    expect(
      applyMovePane(root, { paneId: "p-left", target: { paneId: "g-right", zone: "center" } }),
    ).toEqual({ kind: "obsolete" });
  });
});

function collectNodeStats(node: LayoutNode): {
  blocks: string[];
  singleChildGroups: string[];
  invalidTypes: string[];
} {
  if (node.type === "block") {
    return { blocks: [node.id], singleChildGroups: [], invalidTypes: [] };
  }
  if (node.type === "row" || node.type === "column") {
    const children = node.children ?? [];
    const nested = children.map(collectNodeStats);
    return {
      blocks: nested.flatMap((item) => item.blocks),
      singleChildGroups: [
        ...(children.length < 2 ? [node.id] : []),
        ...nested.flatMap((item) => item.singleChildGroups),
      ],
      invalidTypes: nested.flatMap((item) => item.invalidTypes),
    };
  }
  return { blocks: [], singleChildGroups: [], invalidTypes: [node.type] };
}

const CREATION_ID = "11111111-1111-4111-8111-111111111111";
const EXPECTED_GROUP_ID = layoutIds({ id: CREATION_ID }).groupId;

describe("applyMovePane (pane edge insert)", () => {
  test.each<{
    name: string;
    root: LayoutNode;
    paneId: string;
    target: MovePaneTarget;
    expected: LayoutNode;
  }>([
    {
      name: "same-direction row: left edge inserts sibling before target and splits target weight",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-a", "t1", { size: { weight: 2 }, title: "A", future: "keep-a" }),
          block("p-b", "t2", { size: { weight: 4 } }),
          block("p-c", "t3", { size: { weight: 2 } }),
        ],
      },
      paneId: "p-a",
      target: { paneId: "p-c", zone: "left" },
      expected: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-b", "t2", { size: { weight: 4 } }),
          block("p-a", "t1", { size: { weight: 1 }, title: "A", future: "keep-a" }),
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
    },
    {
      name: "same-direction row: right edge inserts sibling after target and splits target weight",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-a", "t1", { size: { weight: 2 } }),
          block("p-b", "t2", { size: { weight: 4 } }),
          block("p-c", "t3", { size: { weight: 2 } }),
        ],
      },
      paneId: "p-a",
      target: { paneId: "p-b", zone: "right" },
      expected: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-b", "t2", { size: { weight: 2 } }),
          block("p-a", "t1", { size: { weight: 2 } }),
          block("p-c", "t3", { size: { weight: 2 } }),
        ],
      },
    },
    {
      name: "same-direction column: top edge inserts sibling before target and splits unspecified weight (1 -> 0.5)",
      root: {
        id: "tb-1",
        type: "column",
        children: [block("p-a", "t1"), block("p-b", "t2"), block("p-c", "t3")],
      },
      paneId: "p-a",
      target: { paneId: "p-c", zone: "top" },
      expected: {
        id: "tb-1",
        type: "column",
        children: [
          block("p-b", "t2"),
          block("p-a", "t1", { size: { weight: 0.5 } }),
          block("p-c", "t3", { size: { weight: 0.5 } }),
        ],
      },
    },
    {
      name: "same-direction column: bottom edge inserts sibling after target and splits target weight",
      root: {
        id: "tb-1",
        type: "column",
        children: [
          block("p-a", "t1", { size: { weight: 3 } }),
          block("p-b", "t2", { size: { weight: 5 } }),
          block("p-c", "t3", { size: { weight: 2 } }),
        ],
      },
      paneId: "p-c",
      target: { paneId: "p-a", zone: "bottom" },
      expected: {
        id: "tb-1",
        type: "column",
        children: [
          block("p-a", "t1", { size: { weight: 1.5 } }),
          block("p-c", "t3", { size: { weight: 1.5 } }),
          block("p-b", "t2", { size: { weight: 5 } }),
        ],
      },
    },
    {
      name: "different-direction parent: top edge inside row wraps target and source in column inheriting target size",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-a", "t1", { size: { weight: 2 } }),
          block("p-b", "t2", { size: { weight: 3 } }),
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
      paneId: "p-a",
      target: { paneId: "p-b", zone: "top" },
      expected: {
        id: "tb-1",
        type: "row",
        children: [
          {
            id: EXPECTED_GROUP_ID,
            type: "column",
            size: { weight: 3 },
            children: [
              block("p-a", "t1", { size: { weight: 1 } }),
              block("p-b", "t2", { size: { weight: 1 } }),
            ],
          },
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
    },
    {
      name: "different-direction parent: bottom edge inside row wraps target then source in column",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-a", "t1", { size: { weight: 2 } }),
          block("p-b", "t2", { size: { weight: 3 } }),
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
      paneId: "p-a",
      target: { paneId: "p-b", zone: "bottom" },
      expected: {
        id: "tb-1",
        type: "row",
        children: [
          {
            id: EXPECTED_GROUP_ID,
            type: "column",
            size: { weight: 3 },
            children: [
              block("p-b", "t2", { size: { weight: 1 } }),
              block("p-a", "t1", { size: { weight: 1 } }),
            ],
          },
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
    },
    {
      name: "different-direction parent: left edge inside column wraps source then target in row",
      root: {
        id: "tb-1",
        type: "column",
        children: [
          block("p-a", "t1", { size: { weight: 2 } }),
          block("p-b", "t2", { size: { weight: 3 } }),
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
      paneId: "p-a",
      target: { paneId: "p-b", zone: "left" },
      expected: {
        id: "tb-1",
        type: "column",
        children: [
          {
            id: EXPECTED_GROUP_ID,
            type: "row",
            size: { weight: 3 },
            children: [
              block("p-a", "t1", { size: { weight: 1 } }),
              block("p-b", "t2", { size: { weight: 1 } }),
            ],
          },
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
    },
    {
      name: "different-direction parent: right edge inside column wraps target then source in row",
      root: {
        id: "tb-1",
        type: "column",
        children: [
          block("p-a", "t1", { size: { weight: 2 } }),
          block("p-b", "t2", { size: { weight: 3 } }),
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
      paneId: "p-a",
      target: { paneId: "p-b", zone: "right" },
      expected: {
        id: "tb-1",
        type: "column",
        children: [
          {
            id: EXPECTED_GROUP_ID,
            type: "row",
            size: { weight: 3 },
            children: [
              block("p-b", "t2", { size: { weight: 1 } }),
              block("p-a", "t1", { size: { weight: 1 } }),
            ],
          },
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
    },
    {
      name: "collapses source parent with 1 remaining child and inherits parent weight",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-a", "t1", { size: { weight: 2 } }),
          {
            id: "g-right",
            type: "column",
            size: { weight: 3 },
            children: [
              block("p-b", "t2", { size: { weight: 1 } }),
              block("p-c", "t3", { size: { weight: 5 } }),
            ],
          },
        ],
      },
      paneId: "p-b",
      target: { paneId: "p-a", zone: "right" },
      expected: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-a", "t1", { size: { weight: 1 } }),
          block("p-b", "t2", { size: { weight: 1 } }),
          block("p-c", "t3", { size: { weight: 3 } }),
        ],
      },
    },
    {
      name: "collapses 2-pane root row when moving one pane to the other's bottom edge",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-a", "t1", { size: { weight: 3 } }),
          block("p-b", "t2", { size: { weight: 1 } }),
        ],
      },
      paneId: "p-a",
      target: { paneId: "p-b", zone: "bottom" },
      expected: {
        id: EXPECTED_GROUP_ID,
        type: "column",
        children: [
          block("p-b", "t2", { size: { weight: 1 } }),
          block("p-a", "t1", { size: { weight: 1 } }),
        ],
      },
    },
  ])("$name", ({ root, paneId, target, expected }) => {
    expect(applyMovePane(root, { id: CREATION_ID, paneId, target })).toEqual({
      kind: "updated",
      root: expected,
    });
  });

  test("only collapses groups touched by the move and preserves untouched single-child groups and unknown nodes", () => {
    const untouchedGroup: LayoutNode = {
      id: "g-untouched-close",
      type: "column",
      size: { weight: 2 },
      children: [block("p-d", "t4")],
    };
    const unknownNode: LayoutNode = { id: "u-1", type: "future-widget" };
    const root: LayoutNode = {
      id: "tb-1",
      type: "row",
      children: [
        {
          id: "g-touched",
          type: "column",
          size: { weight: 4 },
          children: [block("p-a", "t1"), block("p-b", "t2")],
        },
        block("p-c", "t3", { size: { weight: 2 } }),
        untouchedGroup,
        unknownNode,
      ],
    };

    const result = applyMovePane(root, {
      id: CREATION_ID,
      paneId: "p-a",
      target: { paneId: "p-c", zone: "top" },
    });

    expect(result).toEqual({
      kind: "updated",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-b", "t2", { size: { weight: 4 } }),
          {
            id: EXPECTED_GROUP_ID,
            type: "column",
            size: { weight: 2 },
            children: [
              block("p-a", "t1", { size: { weight: 1 } }),
              block("p-c", "t3", { size: { weight: 1 } }),
            ],
          },
          untouchedGroup,
          unknownNode,
        ],
      },
    });
  });

  test("derives a deterministic non-colliding group id when intent.id is omitted", () => {
    const root: LayoutNode = {
      id: "tb-1",
      type: "row",
      children: [block("p-a", "t1"), block("p-b", "t2")],
    };
    const first = applyMovePane(root, { paneId: "p-a", target: { paneId: "p-b", zone: "top" } });
    const second = applyMovePane(root, { paneId: "p-a", target: { paneId: "p-b", zone: "top" } });
    expect(first).toEqual(second);
    expect(first.kind).toBe("updated");
    if (first.kind !== "updated") throw new Error("Expected updated layout");
    expect(first.root.type).toBe("column");
    expect(first.root.id.length).toBeGreaterThan(0);
    expect(first.root.id).not.toBe("p-a");
    expect(first.root.id).not.toBe("p-b");
  });
});

describe("applyMovePane (layout outer edges)", () => {
  test.each<{
    name: string;
    root: LayoutNode;
    paneId: string;
    zone: Exclude<MovePaneZone, "center">;
    expected: LayoutNode;
  }>([
    {
      name: "same-direction row root: left outer edge inserts first with equal share weight (sum/n)",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-a", "t1", { size: { weight: 2 } }),
          {
            id: "g-col",
            type: "column",
            size: { weight: 4 },
            children: [block("p-b", "t2"), block("p-c", "t3")],
          },
        ],
      },
      paneId: "p-b",
      zone: "left",
      expected: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-b", "t2", { size: { weight: 3 } }),
          block("p-a", "t1", { size: { weight: 2 } }),
          block("p-c", "t3", { size: { weight: 4 } }),
        ],
      },
    },
    {
      name: "same-direction row root: right outer edge inserts last with equal share weight",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-a", "t1", { size: { weight: 2 } }),
          {
            id: "g-col",
            type: "column",
            size: { weight: 4 },
            children: [block("p-b", "t2"), block("p-c", "t3")],
          },
        ],
      },
      paneId: "p-b",
      zone: "right",
      expected: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-a", "t1", { size: { weight: 2 } }),
          block("p-c", "t3", { size: { weight: 4 } }),
          block("p-b", "t2", { size: { weight: 3 } }),
        ],
      },
    },
    {
      name: "same-direction column root: top outer edge inserts first with equal share weight",
      root: {
        id: "tb-1",
        type: "column",
        children: [
          {
            id: "g-row",
            type: "row",
            size: { weight: 3 },
            children: [block("p-a", "t1"), block("p-b", "t2")],
          },
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
      paneId: "p-a",
      zone: "top",
      expected: {
        id: "tb-1",
        type: "column",
        children: [
          block("p-a", "t1", { size: { weight: 2 } }),
          block("p-b", "t2", { size: { weight: 3 } }),
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
    },
    {
      name: "same-direction column root: bottom outer edge inserts last with equal share weight",
      root: {
        id: "tb-1",
        type: "column",
        children: [
          {
            id: "g-row",
            type: "row",
            size: { weight: 3 },
            children: [block("p-a", "t1"), block("p-b", "t2")],
          },
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
      paneId: "p-a",
      zone: "bottom",
      expected: {
        id: "tb-1",
        type: "column",
        children: [
          block("p-b", "t2", { size: { weight: 3 } }),
          block("p-c", "t3", { size: { weight: 1 } }),
          block("p-a", "t1", { size: { weight: 2 } }),
        ],
      },
    },
    {
      name: "different-direction root: top outer edge wraps existing row root in a new column root",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-a", "t1", { size: { weight: 2 } }),
          block("p-b", "t2", { size: { weight: 1 } }),
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
      paneId: "p-a",
      zone: "top",
      expected: {
        id: EXPECTED_GROUP_ID,
        type: "column",
        children: [
          block("p-a", "t1", { size: { weight: 1 } }),
          {
            id: "tb-1",
            type: "row",
            size: { weight: 1 },
            children: [
              block("p-b", "t2", { size: { weight: 1 } }),
              block("p-c", "t3", { size: { weight: 1 } }),
            ],
          },
        ],
      },
    },
    {
      name: "different-direction root: bottom outer edge wraps existing row root in a new column root",
      root: {
        id: "tb-1",
        type: "row",
        children: [block("p-a", "t1"), block("p-b", "t2"), block("p-c", "t3")],
      },
      paneId: "p-b",
      zone: "bottom",
      expected: {
        id: EXPECTED_GROUP_ID,
        type: "column",
        children: [
          {
            id: "tb-1",
            type: "row",
            size: { weight: 1 },
            children: [block("p-a", "t1"), block("p-c", "t3")],
          },
          block("p-b", "t2", { size: { weight: 1 } }),
        ],
      },
    },
    {
      name: "different-direction root: left outer edge wraps existing column root in a new row root",
      root: {
        id: "tb-1",
        type: "column",
        children: [block("p-a", "t1"), block("p-b", "t2"), block("p-c", "t3")],
      },
      paneId: "p-c",
      zone: "left",
      expected: {
        id: EXPECTED_GROUP_ID,
        type: "row",
        children: [
          block("p-c", "t3", { size: { weight: 1 } }),
          {
            id: "tb-1",
            type: "column",
            size: { weight: 1 },
            children: [block("p-a", "t1"), block("p-b", "t2")],
          },
        ],
      },
    },
    {
      name: "different-direction root: right outer edge wraps existing column root in a new row root",
      root: {
        id: "tb-1",
        type: "column",
        children: [block("p-a", "t1"), block("p-b", "t2"), block("p-c", "t3")],
      },
      paneId: "p-c",
      zone: "right",
      expected: {
        id: EXPECTED_GROUP_ID,
        type: "row",
        children: [
          {
            id: "tb-1",
            type: "column",
            size: { weight: 1 },
            children: [block("p-a", "t1"), block("p-b", "t2")],
          },
          block("p-c", "t3", { size: { weight: 1 } }),
        ],
      },
    },
    {
      name: "2-pane row moved to top outer edge collapses old row before wrapping in column",
      root: {
        id: "tb-1",
        type: "row",
        children: [block("p-a", "t1"), block("p-b", "t2")],
      },
      paneId: "p-a",
      zone: "top",
      expected: {
        id: EXPECTED_GROUP_ID,
        type: "column",
        children: [
          block("p-a", "t1", { size: { weight: 1 } }),
          block("p-b", "t2", { size: { weight: 1 } }),
        ],
      },
    },
  ])("$name", ({ root, paneId, zone, expected }) => {
    expect(
      applyMovePane(root, { id: CREATION_ID, paneId, target: { paneId: "root", zone } }),
    ).toEqual({ kind: "updated", root: expected });
  });
});

describe("applyMovePane (no-op, obsolete, invariants, and server write skipping)", () => {
  test.each<{ name: string; root: LayoutNode; paneId: string; target: MovePaneTarget }>([
    {
      name: "dropping on self edge",
      root: { id: "tb-1", type: "row", children: [block("p-a", "t1"), block("p-b", "t2")] },
      paneId: "p-a",
      target: { paneId: "p-a", zone: "left" },
    },
    {
      name: "adjacent sibling in row: left sibling dropped on right sibling's left edge",
      root: {
        id: "tb-1",
        type: "row",
        children: [
          block("p-a", "t1", { size: { weight: 3 } }),
          block("p-b", "t2", { size: { weight: 1 } }),
        ],
      },
      paneId: "p-a",
      target: { paneId: "p-b", zone: "left" },
    },
    {
      name: "adjacent sibling in row: right sibling dropped on left sibling's right edge",
      root: {
        id: "tb-1",
        type: "row",
        children: [block("p-a", "t1"), block("p-b", "t2"), block("p-c", "t3")],
      },
      paneId: "p-b",
      target: { paneId: "p-a", zone: "right" },
    },
    {
      name: "adjacent sibling in column: upper sibling dropped on lower sibling's top edge",
      root: {
        id: "tb-1",
        type: "column",
        children: [block("p-a", "t1"), block("p-b", "t2")],
      },
      paneId: "p-a",
      target: { paneId: "p-b", zone: "top" },
    },
    {
      name: "adjacent sibling in column: lower sibling dropped on upper sibling's bottom edge",
      root: {
        id: "tb-1",
        type: "column",
        children: [block("p-a", "t1"), block("p-b", "t2"), block("p-c", "t3")],
      },
      paneId: "p-c",
      target: { paneId: "p-b", zone: "bottom" },
    },
    {
      name: "first child of root row dropped on root left outer edge",
      root: { id: "tb-1", type: "row", children: [block("p-a", "t1"), block("p-b", "t2")] },
      paneId: "p-a",
      target: { paneId: "root", zone: "left" },
    },
    {
      name: "last child of root row dropped on root right outer edge",
      root: { id: "tb-1", type: "row", children: [block("p-a", "t1"), block("p-b", "t2")] },
      paneId: "p-b",
      target: { paneId: "root", zone: "right" },
    },
    {
      name: "first child of root column dropped on root top outer edge",
      root: { id: "tb-1", type: "column", children: [block("p-a", "t1"), block("p-b", "t2")] },
      paneId: "p-a",
      target: { paneId: "root", zone: "top" },
    },
    {
      name: "last child of root column dropped on root bottom outer edge",
      root: { id: "tb-1", type: "column", children: [block("p-a", "t1"), block("p-b", "t2")] },
      paneId: "p-b",
      target: { paneId: "root", zone: "bottom" },
    },
    {
      name: "single-pane bare block dropped on root edge",
      root: block("p-only", "t1"),
      paneId: "p-only",
      target: { paneId: "root", zone: "top" },
    },
    {
      name: "single-pane row root dropped on root edge",
      root: { id: "tb-1", type: "row", children: [block("p-only", "t1")] },
      paneId: "p-only",
      target: { paneId: "root", zone: "bottom" },
    },
  ])("returns noop for $name", ({ root, paneId, target }) => {
    expect(applyMovePane(root, { paneId, target })).toEqual({ kind: "noop" });
  });

  test("returns obsolete when source or target is missing on edge or outer move", () => {
    const root: LayoutNode = {
      id: "tb-1",
      type: "row",
      children: [block("p-a", "t1"), block("p-b", "t2")],
    };
    expect(
      applyMovePane(root, { paneId: "p-gone", target: { paneId: "p-b", zone: "left" } }),
    ).toEqual({ kind: "obsolete" });
    expect(
      applyMovePane(root, { paneId: "p-a", target: { paneId: "p-gone", zone: "bottom" } }),
    ).toEqual({ kind: "obsolete" });
    expect(
      applyMovePane(root, { paneId: "p-gone", target: { paneId: "root", zone: "top" } }),
    ).toEqual({ kind: "obsolete" });
    expect(
      applyMovePane(root, { paneId: "p-a", target: { paneId: "root", zone: "center" } }),
    ).toEqual({ kind: "obsolete" });
  });

  test("repeated moves across edges, outer edges, and swaps leave zero single-child groups and valid Herdr App nodes", () => {
    let root: LayoutNode = {
      id: "tb-1",
      type: "row",
      children: [block("p-1", "t1"), block("p-2", "t2"), block("p-3", "t3"), block("p-4", "t4")],
    };
    const moves: Array<{ paneId: string; target: MovePaneTarget }> = [
      { paneId: "p-1", target: { paneId: "p-2", zone: "bottom" } },
      { paneId: "p-3", target: { paneId: "p-1", zone: "right" } },
      { paneId: "p-4", target: { paneId: "root", zone: "top" } },
      { paneId: "p-2", target: { paneId: "p-4", zone: "left" } },
      { paneId: "p-1", target: { paneId: "root", zone: "right" } },
      { paneId: "p-3", target: { paneId: "p-2", zone: "center" } },
      { paneId: "p-4", target: { paneId: "p-1", zone: "top" } },
      { paneId: "p-2", target: { paneId: "root", zone: "bottom" } },
    ];

    for (const [index, move] of moves.entries()) {
      const result = applyMovePane(root, {
        id: `11111111-1111-4111-8111-${String(index + 1).padStart(12, "0")}`,
        ...move,
      });
      expect(result.kind).toBe("updated");
      if (result.kind !== "updated") throw new Error("Expected updated layout");
      root = result.root;
      const stats = collectNodeStats(root);
      expect([...stats.blocks].sort()).toEqual(["p-1", "p-2", "p-3", "p-4"]);
      expect(stats.singleChildGroups).toEqual([]);
      expect(stats.invalidTypes).toEqual([]);
      expect(
        versionedLayoutSchema.safeParse({
          version: index + 1,
          value: { spaces: [{ id: "sp-1", tabs: [{ id: "tb-1", root }] }] },
        }).success,
      ).toBe(true);
    }
  });

  test("server editLayout skips document write on noop edge/outer move and writes on valid edge move", async () => {
    const store = memoryDocuments({
      spaces: [
        {
          id: "sp-1",
          tabs: [
            {
              id: "tb-1",
              root: {
                id: "tb-1",
                type: "row",
                children: [block("p-a", "t1"), block("p-b", "t2")],
              },
            },
          ],
        },
      ],
    });

    const noop = await editLayout(store.documents, {
      coreId: "core",
      version: 1,
      intent: {
        kind: "move-pane",
        spaceId: "sp-1",
        tabId: "tb-1",
        paneId: "p-a",
        target: { paneId: "p-b", zone: "left" },
      },
    });
    expect(noop).toMatchObject({ kind: "settled", obsolete: false, snapshot: { version: 1 } });

    const moved = await editLayout(store.documents, {
      coreId: "core",
      version: 1,
      intent: {
        kind: "move-pane",
        id: CREATION_ID,
        spaceId: "sp-1",
        tabId: "tb-1",
        paneId: "p-a",
        target: { paneId: "root", zone: "top" },
      },
    });
    expect(moved).toMatchObject({ kind: "settled", obsolete: false, snapshot: { version: 2 } });
  });
});
