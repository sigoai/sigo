import { describe, expect, it } from "vitest";

import {
  formatTaskEventSummary,
  listTaskEventsResultSchema,
  mergeTaskLabelActivity,
  type TaskEvent,
} from "./contract.ts";

const bug = { id: "bug", name: "Bug" };
const safari = { id: "safari", name: "Safari" };

function labelEvent(
  createdAt: number,
  addedLabels: (typeof bug)[],
  removedLabels: (typeof bug)[],
  overrides?: Partial<TaskEvent>,
): TaskEvent {
  return {
    id: String(createdAt),
    taskId: "task-1",
    actorAccountId: "mei",
    actorName: "Mei",
    via: "Codex",
    kind: "labels_changed",
    fromValue: null,
    toValue: null,
    note: null,
    createdAt,
    payload: { addedLabels, removedLabels },
    ...overrides,
  };
}

describe("Task Activity query", () => {
  it("rejects a known event with an invalid payload even alongside a future kind", () => {
    const event = labelEvent(1, [bug], []);
    const response = {
      events: [
        { ...event, kind: "future_event" },
        { ...event, id: "2", kind: "sub_tasks_added", payload: { subTasks: [] } },
      ],
    };
    expect(listTaskEventsResultSchema.safeParse(response).success).toBe(false);
  });
});

describe("Task label Activity", () => {
  it("combines consecutive changes through one agent for five minutes from the first change", () => {
    const first = labelEvent(0, [bug], [], { reason: "First reason" });
    const second = labelEvent(300_000, [safari], [{ ...bug, name: "Regression" }], {
      reason: "Second reason",
    });
    const afterWindow = labelEvent(300_001, [bug], []);
    const activity = mergeTaskLabelActivity([first, second, afterWindow]);

    expect(activity).toMatchObject([
      {
        id: first.id,
        createdAt: second.createdAt,
        payload: { addedLabels: [safari], removedLabels: [] },
        mergedReasons: [
          { id: first.id, text: "First reason" },
          { id: second.id, text: "Second reason" },
        ],
      },
      afterWindow,
    ]);
  });

  it("preserves boundaries for different accounts, agents and kinds of events", () => {
    const activity = [
      labelEvent(0, [bug], []),
      labelEvent(1, [], [bug], { actorAccountId: "someone-else", actorName: "Mei" }),
      labelEvent(2, [bug], [], { actorAccountId: "someone-else", via: "Claude" }),
      labelEvent(3, [], [], { kind: "status_changed", payload: undefined }),
      labelEvent(4, [], [bug], { actorAccountId: "someone-else", via: "Claude" }),
      labelEvent(5, [bug], [], { actorAccountId: "someone-else", via: undefined }),
    ];
    expect(mergeTaskLabelActivity(activity)).toEqual(activity);
  });

  it("drops canceled changes but preserves their reasons under the acting agent", () => {
    const add = labelEvent(0, [bug], []);
    const remove = labelEvent(1, [], [bug]);
    expect(mergeTaskLabelActivity([add, remove])).toEqual([]);

    const [activity] = mergeTaskLabelActivity([
      { ...add, reason: "Add reason" },
      { ...remove, reason: "Remove reason" },
    ]);
    expect(activity?.via).toBe("Codex");
    expect(activity?.mergedReasons?.map(({ text }) => text)).toEqual([
      "Add reason",
      "Remove reason",
    ]);
    expect(activity && formatTaskEventSummary(activity)).toBe("Mei made no lasting label changes");
  });

  it("keeps distinct labels with the same historical name", () => {
    const activity = mergeTaskLabelActivity([
      labelEvent(0, [bug], []),
      labelEvent(1, [], [{ id: "old-bug", name: "Bug" }]),
    ]);
    expect(activity.map(({ payload }) => payload)).toEqual([
      { addedLabels: [bug], removedLabels: [{ id: "old-bug", name: "Bug" }] },
    ]);
  });
});
