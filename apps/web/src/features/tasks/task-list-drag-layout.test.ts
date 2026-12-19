import { describe, expect, it } from "vitest";

import { listDragDestination, listDragGap, type ListDragRow } from "./task-list-drag-layout.ts";

const rows: ListDragRow[] = [
  { index: 0, columnId: "planned", start: 0, size: 42 },
  { index: 1, columnId: "planned", taskId: "a", start: 42, size: 36 },
  { index: 2, columnId: "next", start: 78, size: 42 },
  { index: 3, columnId: "next", taskId: "b", start: 120, size: 36 },
  { index: 4, columnId: "next", taskId: "c", start: 156, size: 36 },
];

describe("logical List drag placement", () => {
  it("resolves a destination between rows and keeps an open gap stable", () => {
    const moving = new Set(["a"]);
    const target = { columnId: "next", beforeTaskId: "c" };
    expect(listDragDestination(rows, 151, moving, "manual", null)).toEqual(target);
    const gap = listDragGap(rows, target, 36);
    expect(gap).toEqual({ index: 4, start: 156, size: 36, placement: target });
    expect(listDragDestination(rows, 175, moving, "manual", gap)).toEqual(target);
    expect(listDragDestination(rows, 220, moving, "manual", gap)).toEqual({ columnId: "next" });
  });

  it("resolves a header, skips moving rows, and omits positions in sorted views", () => {
    const moving = new Set(["a", "b"]);
    expect(listDragDestination(rows, 100, moving, "manual", null)).toEqual({
      columnId: "next",
      beforeTaskId: "c",
    });
    expect(listDragDestination(rows, 100, moving, "priority", null)).toEqual({ columnId: "next" });
    expect(listDragDestination(rows, -1, moving, "manual", null)).toBeNull();
  });
});
