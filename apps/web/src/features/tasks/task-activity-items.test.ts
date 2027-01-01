import type { DiscussionThread } from "@sigo/comments/client";
import type { TaskEvent } from "@sigo/tasks/contract";
import { expect, it } from "vitest";

import { taskActivityItems } from "./task-activity-items.ts";
import { makeComment } from "./task-list-test-fixture.tsx";

function event(id: string, createdAt: number, fields: Partial<TaskEvent> = {}): TaskEvent {
  return {
    id,
    taskId: "t-1",
    kind: "status_changed",
    actorAccountId: "acc-mei",
    actorName: "Mei",
    fromValue: null,
    toValue: null,
    note: null,
    createdAt,
    ...fields,
  };
}

function thread(id: string, createdAt: number, unsentIds: string[] = []): DiscussionThread {
  const comments = [makeComment({ id, body: id, createdAt })];
  return {
    id,
    subject: { kind: "task", id: "t-1" },
    resolution: null,
    comments,
    unsentIds,
    reactions: [],
  };
}

const order = (events: TaskEvent[], threads: DiscussionThread[]) =>
  taskActivityItems(events, threads).map((item) =>
    item.kind === "event"
      ? item.event.id
      : `${item.label}: ${item.events.map(({ id }) => id).join(",")}`,
  );

it("puts a thread at the time of its first comment", () => {
  expect(
    order(
      [event("made", 10), event("moved", 20), event("done", 40)],
      [thread("a", 20), thread("b", 30)],
    ),
  ).toEqual(["made", "moved", "a", "b", "done"]);
});

it("puts a thread that waits to be sent last, whatever the clock of the device says", () => {
  expect(order([event("moved", 20)], [thread("sent", 10), thread("waits", 5, ["waits"])])).toEqual([
    "sent",
    "moved",
    "waits",
  ]);
});

it("keeps in sight where the Task is mentioned", () => {
  const run = [1, 2, 3, 4].map((at) => event(`e${at}`, at));
  const said = event("said", 5, { kind: "mentioned" });
  expect(order([...run, said, event("e6", 6)], [])).toEqual([
    "Show 2 earlier events: e1,e2",
    "e3",
    "e4",
    "said",
    "e6",
  ]);
});

it("folds and merges events only between two threads", () => {
  const run = [1, 2, 3, 4].map((at) => event(`e${at}`, at));
  expect(order(run, [thread("a", 5)])).toEqual(["Show 2 earlier events: e1,e2", "e3", "e4", "a"]);
  expect(order(run, [thread("a", 2)])).toEqual(["e1", "e2", "a", "e3", "e4"]);

  const label = (id: string, at: number) =>
    event(id, at, {
      kind: "labels_changed",
      payload: { addedLabels: [{ id, name: id }], removedLabels: [] },
    });
  expect(order([label("bug", 1), label("ios", 3)], [thread("a", 2)])).toEqual(["bug", "a", "ios"]);
});

it("says once that a result came or was decided about, without the move that comes with it", () => {
  const work = {
    id: "w",
    environmentId: "e",
    environmentName: "Mac",
    agentName: "Codex",
    startedAt: 1,
  };
  const events = [
    event("began", 5),
    event("moved", 10),
    event("delivered", 10, {
      kind: "work_ended",
      payload: { work, outcome: "completed", revision: 1 },
    }),
    event("asked", 20, {
      kind: "review_decided",
      payload: { revision: 1, decision: "changes_requested" },
    }),
    event("moved again", 20),
  ];
  expect(order(events, [])).toEqual(["began", "delivered", "asked"]);
});
