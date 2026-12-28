import { taskUpdatesCollectionDescriptor } from "@sigo/tasks/client";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { NOW, makeComment, makeUpdate } from "../src/features/tasks/task-list-test-fixture.tsx";
import { TASK, openTask } from "./task-activity-fixture.tsx";

import "../src/styles.css";

// Opening a Task that has something new (TaskActivity `unread` and DeskTaskDetail `comments-unread`
// boards, decision 0215), with the layout and scrolling of a browser.

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Threads `c-0` with its reply `c-1`, `c-2` with `c-3`, and so on. */
const TALK = Array.from({ length: 40 }, (_, index) =>
  makeComment({
    id: `c-${index}`,
    threadId: `c-${index - (index % 2)}`,
    body: `Comment number ${index}.`,
    createdAt: NOW - (40 - index) * 60_000,
  }),
);
const update = (firstCommentId: string | null, through = 7) =>
  makeUpdate({ id: TASK.id, firstCommentId, through });

const scroller = () => screen.getByRole("region", { name: "Task" });
const line = () => screen.queryByRole("separator", { name: "New since you were here" });
const article = (text: string) => screen.getByText(text).closest("article");
const unread = (session: WorkspaceSyncSession) =>
  session.getCollection(taskUpdatesCollectionDescriptor).list();

function isOnScreen(element: Element | null) {
  const view = scroller().getBoundingClientRect();
  const box = element?.getBoundingClientRect();
  return box !== undefined && box.top >= view.top && box.bottom <= view.bottom;
}

test.each([
  ["a thread", "c-24"],
  ["a reply", "c-25"],
])("opens at the first new comment, under a line, when it is %s", async (_, id) => {
  const { session } = await openTask(TALK, { height: 500, update: update(id) });
  const target = article(`Comment number ${id.slice(2)}.`);
  expect(isOnScreen(target)).toBe(true);
  expect(isOnScreen(line())).toBe(true);
  expect(target?.getBoundingClientRect().top).toBeGreaterThan(
    line()?.getBoundingClientRect().bottom ?? Infinity,
  );
  // Nobody asked for exactly this comment.
  expect(target).not.toHaveAttribute("data-lit");
  const before = article(`Comment number ${Number(id.slice(2)) - 1}.`);
  expect(before?.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    line()?.getBoundingClientRect().top ?? 0,
  );

  // It is read, and the line stays for as long as the page is there.
  await waitFor(() => expect(unread(session)).toEqual([]));
  expect(line()).toBeInTheDocument();
});

test("goes to the comment of a link, and still says where the new ones start", async () => {
  await openTask(TALK, { height: 500, linked: "c-4", update: update("c-30") });
  expect(isOnScreen(article("Comment number 4."))).toBe(true);
  await waitFor(() => expect(line()).toBeInTheDocument());
  expect(isOnScreen(line())).toBe(false);
});

test("stays at the top when only the Task changed, and reads that too", async () => {
  const { session } = await openTask(TALK, { height: 500, update: update(null) });
  await waitFor(() => expect(unread(session)).toEqual([]));
  expect(line()).toBeNull();
  expect(scroller().scrollTop).toBe(0);
});

test("reads what comes while the page is on the screen, and waits while it is hidden", async () => {
  const { session } = await openTask(TALK.slice(0, 2), { height: 500 });
  const mutate = vi.spyOn(session, "mutate");
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() =>
    session
      .getCollection(taskUpdatesCollectionDescriptor)
      .applyOptimisticUpsert("arrived", update("c-1", 9)),
  );
  expect(mutate).not.toHaveBeenCalled();
  visibility.mockReturnValue("visible");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  expect(mutate).toHaveBeenCalledTimes(1);
  // A row that comes back after a refusal does not make it ask again and again.
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  expect(mutate).toHaveBeenCalledTimes(1);
  // The page does not move for what comes while it is read.
  expect(within(scroller()).queryByRole("separator")).toBeNull();
});
