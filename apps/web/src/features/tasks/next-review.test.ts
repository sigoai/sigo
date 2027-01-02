import { DEFAULT_TASK_STATUSES, type TaskRow } from "@sigo/tasks/contract";
import { expect, it } from "vitest";

import { nextReview } from "./next-review.ts";
import { makeTask } from "./testing/task-detail-fixture.tsx";

const waits = (id: string, fields: Partial<TaskRow> = {}) =>
  makeTask({
    id,
    title: id,
    statusId: "status_in_review",
    assignee: { kind: "member", accountId: "acc-zio" },
    delivery: { revision: 1, state: "open" },
    ...fields,
  });

const from = (rows: readonly TaskRow[], listed?: readonly string[]) =>
  nextReview({
    rows,
    statuses: DEFAULT_TASK_STATUSES,
    taskId: "here",
    accountId: "acc-zio",
    listed,
    waitingSince: (id) => ({ old: 1, new: 9 })[id],
  })?.id;

it("goes on in the list that the Task was opened from, and round it", () => {
  const rows = [waits("old"), waits("before"), waits("here"), waits("after")];
  expect(from(rows, ["before", "here", "no-result", "after"])).toBe("after");
  expect(from(rows, ["before", "after", "here"])).toBe("before");
});

it("takes the longest wait when the list has none", () => {
  expect(from([waits("new"), waits("here"), waits("old")])).toBe("old");
  expect(from([waits("new"), waits("old")], ["here"])).toBe("old");
});

it("names only what this person is asked about", () => {
  expect(
    from([
      waits("here"),
      waits("mei", { assignee: { kind: "member", accountId: "acc-mei" } }),
      waits("nobody", { assignee: null }),
      waits("decided", { delivery: { revision: 2, state: "changes_requested" } }),
      waits("closed", { statusId: "status_accepted" }),
      waits("deleted", { deletedAt: 1 }),
      makeTask({ id: "none", title: "none" }),
    ]),
  ).toBeUndefined();
});

it("leaves out what is reviewed with a Task above, and names that Task once it has its result", () => {
  const below = waits("below", { parentTaskId: "round" });
  const work = {
    id: "work",
    environmentId: "mac",
    environmentName: "MacBook Pro",
    agentName: "Codex",
    startedAt: 1,
  };
  const round = { ...waits("round"), work };
  expect(from([waits("here"), below, { ...round, delivery: undefined }])).toBeUndefined();
  expect(from([waits("here"), below, waits("round")])).toBe("round");
});
