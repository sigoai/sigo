import { DEFAULT_TASK_STATUSES, type TaskRow } from "@sigo/tasks/contract";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TaskRelationFacts, type TaskRelationFact } from "./task-relation-facts.tsx";

function related(number: number, statusId = "status_planned"): TaskRelationFact {
  const id = `t${String(number)}`;
  const other = {
    id,
    number,
    identifier: `PAY-${String(number)}`,
    title: `Task ${String(number)}`,
    statusId,
  } as TaskRow;
  return {
    side: "related_to",
    other,
    relation: { kind: "related_to", taskId: "t0", relatedTaskId: id },
  };
}

function renderFacts(facts: readonly TaskRelationFact[]) {
  render(
    <TaskRelationFacts
      facts={facts}
      statuses={DEFAULT_TASK_STATUSES}
      canMutate
      onOpenTask={vi.fn()}
      onRemove={vi.fn()}
    />,
  );
  return within(screen.getByRole("region", { name: "Related to" }));
}

const keys = (group: ReturnType<typeof renderFacts>) =>
  group.getAllByRole("listitem").map((item) => item.textContent);

describe("TaskRelationFacts", () => {
  afterEach(cleanup);

  it("shows unfinished Tasks first, and folds all but three of five", async () => {
    const group = renderFacts([
      related(1, "status_accepted"),
      related(2),
      related(3),
      related(4, "status_canceled"),
      related(5),
    ]);
    expect(keys(group)).toEqual(["PAY-2Task 2", "PAY-3Task 3", "PAY-5Task 5"]);
    const more = group.getByRole("button", { name: "2 more: Related to" });
    await userEvent.click(more);
    expect(keys(group)).toHaveLength(5);
    expect(group.getByRole("button", { name: "Show fewer: Related to" })).toHaveFocus();
  });

  it("shows a fourth one in place of `1 more`", () => {
    const group = renderFacts([related(1), related(2), related(3), related(4)]);
    expect(keys(group)).toHaveLength(4);
    expect(group.queryByRole("button", { name: /more/ })).toBeNull();
  });
});
