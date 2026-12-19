import { describe, expect, it } from "vitest";

import { boardDragDestination } from "./task-board-selection.ts";

describe("Board pointer placement", () => {
  it("inserts before the next logical Task after the last mounted card", () => {
    const tasks = ["one", "two", "three", "four"].map((id) => ({ id }));
    const column = document.createElement("section");
    const card = document.createElement("article");
    card.dataset.taskBoardCard = "two";
    card.dataset.taskId = "two";
    card.getBoundingClientRect = () => new DOMRect(0, 100, 200, 80);
    column.append(card);
    expect(
      boardDragDestination(
        { sourceId: "source", targetId: "column", targetElement: column, x: 100, y: 180 },
        "manual",
        null,
        null,
        tasks,
      ),
    ).toEqual({ columnId: "column", beforeTaskId: "three" });
  });
});
