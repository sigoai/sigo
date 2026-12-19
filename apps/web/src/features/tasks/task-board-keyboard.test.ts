import { describe, expect, it } from "vitest";

import {
  keyboardMovePosition,
  keyboardPlacement,
  type LogicalTaskCell,
} from "./task-board-keyboard.ts";

const cells: LogicalTaskCell[] = [
  { id: "a", name: "Next up", columnIndex: 0, laneIndex: 0, tasks: [{ id: "1" }, { id: "2" }] },
  { id: "b", name: "In progress", columnIndex: 1, laneIndex: 0, tasks: [{ id: "3" }, { id: "4" }] },
  { id: "c", name: "Urgent, In progress", columnIndex: 1, laneIndex: 1, tasks: [] },
];

describe("logical keyboard moves", () => {
  it("moves across columns at the same position and excludes moving Tasks", () => {
    const moving = new Set(["2", "3"]);
    const next = keyboardMovePosition(cells, moving, { cellId: "a", index: 1 }, "ArrowRight", true);
    expect(next).toEqual({ cellId: "b", index: 1 });
    expect(keyboardPlacement(cells, moving, next)).toEqual({ columnId: "b" });
    expect(keyboardMovePosition(cells, moving, next, "ArrowUp", true)).toEqual({
      cellId: "b",
      index: 0,
    });
    expect(keyboardMovePosition(cells, moving, next, "ArrowDown", true)).toEqual({
      cellId: "c",
      index: 0,
    });
  });
});
