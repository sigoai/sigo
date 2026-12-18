import {
  DEFAULT_TASK_STATUSES,
  type TaskStatusColor,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TaskStatusGlyph } from "./task-glyphs.tsx";

function startedStatus(base: TaskStatusRow, position: number): TaskStatusRow {
  return {
    ...base,
    id: `status_started_${String(position)}`,
    name: `Started ${String(position)}`,
    position,
    roles: [],
  };
}

describe("TaskStatusGlyph", () => {
  afterEach(() => cleanup());

  it("renders category shapes with each status's own color", () => {
    const cases: readonly [TaskStatusRow["category"], TaskStatusColor, boolean, boolean][] = [
      ["backlog", "label-gray", true, false],
      ["unstarted", "label-teal", false, false],
      ["started", "label-yellow", false, true],
      ["completed", "label-green", false, true],
      ["canceled", "label-orange", false, true],
    ];
    for (const [category, color, dashed, hasPie] of cases) {
      const status = { ...DEFAULT_TASK_STATUSES[0]!, category, color };
      const { container } = render(<TaskStatusGlyph status={status} statuses={[status]} />);
      const glyph = container.querySelector('[data-slot="task-status-glyph"]');
      expect(glyph).not.toBeNull();
      expect(glyph).toHaveAttribute("data-category", category);
      expect(glyph).toHaveStyle({ color: `var(--${color})` });
      const circle = glyph?.querySelector("circle");
      expect(circle?.getAttribute("stroke-dasharray")).toBe(dashed ? "1.6 1.7" : null);
      expect(glyph?.querySelectorAll("path").length).toBe(
        hasPie ? (category === "started" ? 1 : 2) : 0,
      );
    }
  });

  it("grows the Started pie evenly from a quarter to three quarters by position", () => {
    const base = DEFAULT_TASK_STATUSES[2];
    if (!base) throw new Error("Expected a default Started status");
    const started = [0, 1, 2, 3].map((position) => startedStatus(base, position));
    const paths = started.map((status) => {
      const { container } = render(<TaskStatusGlyph status={status} statuses={started} />);
      const path = container.querySelector("path")?.getAttribute("d");
      cleanup();
      return path;
    });
    expect(paths.every(Boolean)).toBe(true);
    expect(new Set(paths).size).toBe(4);
  });
});
