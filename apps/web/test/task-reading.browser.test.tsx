import { commentsCollectionDescriptor } from "@sigo/comments/client";
import { subjectUpdatesCollectionDescriptor } from "@sigo/comments/client";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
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
  session.getCollection(subjectUpdatesCollectionDescriptor).list();

function isOnScreen(element: Element | null) {
  const view = scroller().getBoundingClientRect();
  const box = element?.getBoundingClientRect();
  return box !== undefined && box.top >= view.top && box.bottom <= view.bottom;
}

test.each([
  ["a thread", "c-24"],
  ["a reply", "c-25"],
])("opens at the first new comment, under a line, when it is %s", async (_, id) => {
  const { session } = await openTask(TALK, { height: 500, synced: true, update: update(id) });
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
  await openTask(TALK, { height: 500, synced: true, linked: "c-4", update: update("c-30") });
  expect(isOnScreen(article("Comment number 4."))).toBe(true);
  await waitFor(() => expect(line()).toBeInTheDocument());
  expect(isOnScreen(line())).toBe(false);
});

test("stays at the top when only the Task changed, and reads that too", async () => {
  const { session } = await openTask(TALK, { height: 500, synced: true, update: update(null) });
  await waitFor(() => expect(unread(session)).toEqual([]));
  expect(line()).toBeNull();
  expect(scroller().scrollTop).toBe(0);
});

test("reads what comes while the page is on the screen, and waits while it is hidden", async () => {
  const { session } = await openTask(TALK.slice(0, 2), { height: 500, synced: true });
  const mutate = vi.spyOn(session, "mutate");
  const visibility = vi.spyOn(document, "visibilityState", "get");
  const show = (state: DocumentVisibilityState) => {
    visibility.mockReturnValue(state);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
  };
  show("hidden");
  act(() =>
    session
      .getCollection(subjectUpdatesCollectionDescriptor)
      .applyOptimisticUpsert("arrived", update("c-1", 9)),
  );
  expect(mutate).not.toHaveBeenCalled();
  show("visible");
  expect(mutate).toHaveBeenCalledTimes(1);
  // Coming back says what is new, and asks once, also if the row should come back after a refusal.
  expect(line()).toBeInTheDocument();
  show("hidden");
  show("visible");
  expect(mutate).toHaveBeenCalledTimes(1);
});

/** A page that opens with what the device has, and the catch-up that then brings a reply to `c-24`. */
async function openBehind() {
  const { session, sync } = await openTask(TALK, { height: 500 });
  return {
    session,
    catchUp: () => {
      act(() => {
        session
          .getPartition(TASK.id)
          .getCollection(commentsCollectionDescriptor)
          .applyOptimisticUpsert(
            "late",
            makeComment({
              id: "late",
              threadId: "c-24",
              body: "Came late.",
              createdAt: NOW - 1_000,
            }),
          );
        session
          .getCollection(subjectUpdatesCollectionDescriptor)
          .applyOptimisticUpsert("late-news", update("late"));
      });
      // Nothing is read before the device knows all that is new.
      expect(unread(session)).toHaveLength(1);
      sync();
    },
  };
}
const pill = () => screen.queryByRole("button", { name: "1 new comment" });

test("opens at the first new comment also when it comes with the catch-up", async () => {
  const { session, catchUp } = await openBehind();
  catchUp();
  await waitFor(() => expect(isOnScreen(article("Came late."))).toBe(true));
  expect(isOnScreen(line())).toBe(true);
  expect(pill()).toBeNull();
  await waitFor(() => expect(unread(session)).toEqual([]));
  expect(line()).toBeInTheDocument();
});

test.each([
  [
    "did something",
    async () => void scroller().dispatchEvent(new WheelEvent("wheel", { bubbles: true })),
  ],
  ["looked at it for a while", () => act(() => new Promise((resolve) => setTimeout(resolve, 600)))],
])("does not move the page for the catch-up once somebody %s", async (_, read) => {
  const { session, catchUp } = await openBehind();
  await act(read);
  const { scrollTop } = scroller();
  catchUp();
  await waitFor(() => expect(unread(session)).toEqual([]));
  expect(scroller().scrollTop).toBe(scrollTop);
  expect(line()).toBeInTheDocument();
  expect(isOnScreen(line())).toBe(false);
  // This leads there instead.
  expect(pill()).toBeVisible();
});
