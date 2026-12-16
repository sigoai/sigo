import { describe, expect, it } from "vitest";

import { parseSubTaskPaste, selectPastedSubTasks } from "./sub-task-paste.ts";

describe("pasted sub-tasks", () => {
  it("interprets mixed indentation, numbering, checkboxes and CJK titles without blank rows", () => {
    const rows = parseSubTaskPaste(
      "1. 设计\r\n\t- [x] Review\r\n\t  • 校对\n\n    2) Test\n* [ ] Ship",
    );
    expect(rows).toEqual([
      { title: "设计", parentIndex: null, depth: 0, checkedOff: false },
      { title: "Review", parentIndex: 0, depth: 1, checkedOff: true },
      { title: "校对", parentIndex: 1, depth: 2, checkedOff: false },
      { title: "Test", parentIndex: 0, depth: 1, checkedOff: false },
      { title: "Ship", parentIndex: null, depth: 0, checkedOff: false },
    ]);
    expect(selectPastedSubTasks(rows, new Set([0, 2, 3, 4]))).toEqual([
      { index: 0, title: "设计", parentIndex: null },
      { index: 2, title: "校对", parentIndex: 0 },
      { index: 3, title: "Test", parentIndex: 0 },
      { index: 4, title: "Ship", parentIndex: null },
    ]);
  });

  it("promotes selected descendants of excluded roots in source order", () => {
    const rows = parseSubTaskPaste(
      "[X] Remove\n  - Keep\n    - [x] Skip\n      - Keep too\n  - Another",
    );
    expect(selectPastedSubTasks(rows, new Set([1, 3, 4]))).toEqual([
      { index: 1, title: "Keep", parentIndex: null },
      { index: 3, title: "Keep too", parentIndex: 1 },
      { index: 4, title: "Another", parentIndex: null },
    ]);
  });
});
