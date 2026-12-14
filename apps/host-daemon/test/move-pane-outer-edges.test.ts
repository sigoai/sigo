import { applyMovePane, type LayoutNode, type MovePaneZone } from "@sigo/layout/contract";
import { describe, expect, test } from "vitest";

import { block, CREATION_ID, EXPECTED_GROUP_ID } from "./move-pane-fixtures.ts";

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
