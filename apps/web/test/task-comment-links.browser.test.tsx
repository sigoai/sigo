import {
  commentThreadsCollectionDescriptor,
  commentsCollectionDescriptor,
} from "@sigo/comments/client";
import type { CommentRow } from "@sigo/comments/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { userEvent } from "vitest/browser";

import {
  clearAllTaskCommentDrafts,
  taskCommentDrafts,
} from "../src/features/tasks/task-comment-drafts.ts";
import { NOW, WORKSPACE, makeComment } from "../src/features/tasks/task-list-test-fixture.tsx";
import { TASK, openTask } from "./task-activity-fixture.tsx";

import "../src/styles.css";

// Going to one comment of a Task, and staying where one reads (TaskActivity and DeskTaskDetail boards,
// decision 0215), with the layout and scrolling of a browser.

afterEach(() => {
  cleanup();
  clearAllTaskCommentDrafts("https://api.sigo.sh");
});

const LONG = Array.from({ length: 30 }, (_, line) => `Line ${line} of the report.`).join("\n\n");

/** Threads of `size` comments. Those of two are `c-0` with its reply `c-1`, `c-2` with `c-3`, and so on. */
function talk(count: number, bodyOf = (index: number) => `Comment number ${index}.`, size = 2) {
  return Array.from({ length: count }, (_, index) =>
    makeComment({
      id: `c-${index}`,
      threadId: `c-${index - (index % size)}`,
      body: bodyOf(index),
      createdAt: NOW - (count - index) * 60_000,
    }),
  );
}

const scroller = () => screen.getByRole("region", { name: "Task" });
const activity = () => within(screen.getByRole("region", { name: "Activity" }));
const all = () => activity().queryAllByRole("article");
const byText = (text: string) => {
  const comment = activity().getByText(text).closest("article");
  if (!comment) throw new Error(`No comment says ${text}`);
  return comment;
};
const frame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
const readingStarts = () => new Promise((resolve) => setTimeout(resolve, 550));
const news = () => screen.queryByRole("button", { name: /new comments?$/ });

function isOnScreen(element: Element) {
  const view = scroller().getBoundingClientRect();
  const box = element.getBoundingClientRect();
  return box.top >= view.top && box.top + 28 <= view.bottom;
}

function arrive(session: WorkspaceSyncSession, comment: CommentRow) {
  if (comment.id === comment.threadId)
    session
      .getPartition(TASK.id)
      .getCollection(commentThreadsCollectionDescriptor)
      .applyOptimisticUpsert(`t:${comment.id}`, {
        id: comment.id,
        subject: { kind: "task", id: TASK.id },
        resolution: null,
      });
  session
    .getPartition(TASK.id)
    .getCollection(commentsCollectionDescriptor)
    .applyOptimisticUpsert(`c:${comment.id}`, comment);
}

test("a link leads to its comment, lights it for a moment, and shows all of its text", async () => {
  await openTask(
    talk(300, (index) => (index === 201 ? LONG : `Comment number ${index}.`)),
    { height: 500, linked: "c-201" },
  );
  const target = byText("Line 0 of the report.");
  expect(isOnScreen(target)).toBe(true);
  expect(target).toHaveFocus();
  expect(target).toHaveAttribute("data-lit");
  expect(within(target).getByRole("button", { name: "Show less" })).toBeInTheDocument();

  // The others come in around it, and it stays where it is.
  const { top } = target.getBoundingClientRect();
  await waitFor(() => expect(all()).toHaveLength(300));
  await frame();
  expect(Math.abs(target.getBoundingClientRect().top - top)).toBeLessThan(1);
  await waitFor(() => expect(target).not.toHaveAttribute("data-lit"), { timeout: 4_000 });
  expect(within(target).getByRole("button", { name: "Show less" })).toBeInTheDocument();
});

test("a link to a deleted comment leads to its place, or says that it is gone", async () => {
  const comments = [
    ...talk(60).filter(({ id }) => id !== "c-40"),
    { ...makeComment({ id: "c-40", body: "" }), body: null, deletedAt: NOW },
  ];
  const { show } = await openTask(comments, { height: 500, linked: "c-40" });
  const place = activity().getByText("Comment deleted").parentElement;
  expect(place && isOnScreen(place)).toBe(true);
  expect(screen.queryByText("This comment was deleted")).toBeNull();

  show({ linked: "c-900" });
  // Without a connection nobody can tell whether it was deleted or is only new.
  await frame();
  expect(screen.queryByText("This comment was deleted")).toBeNull();
  show({ linked: "c-900", offline: true });
  expect(await screen.findByText("This comment loads when you are online")).toBeVisible();
});

test("comments that arrive do not move the page, and are counted until they are seen", async () => {
  const { session } = await openTask(talk(40), { height: 400 });
  await waitFor(() => expect(all()).toHaveLength(40));
  const reading = byText("Comment number 20.");
  reading.scrollIntoView({ block: "center" });
  await readingStarts();
  const { top } = reading.getBoundingClientRect();

  const later = { createdAt: NOW, authorId: "acc-mei" };
  arrive(session, makeComment({ id: "n-1", body: "Below, first.", ...later }));
  arrive(session, makeComment({ id: "n-2", body: "Below, second.", ...later }));
  arrive(
    session,
    makeComment({ id: "mine", body: "My own.", createdAt: NOW, authorId: "acc-zio" }),
  );
  await waitFor(() => expect(news()).toHaveTextContent("2 new comments"));
  arrive(session, makeComment({ id: "n-0", threadId: "c-0", body: "Above.", ...later }));
  await waitFor(() => expect(news()).toHaveTextContent("3 new comments"));
  expect(Math.abs(reading.getBoundingClientRect().top - top)).toBeLessThan(1);

  // The first of them stands above. After it, the other two are left.
  await userEvent.click(news()!);
  expect(isOnScreen(byText("Above."))).toBe(true);
  expect(byText("Above.")).toHaveAttribute("data-lit");
  await waitFor(() => expect(news()).toHaveTextContent("2 new comments"));
  await userEvent.click(news()!);
  expect(isOnScreen(byText("Below, first."))).toBe(true);
  scroller().scrollTop = scroller().scrollHeight;
  await waitFor(() => expect(news()).toBeNull());
});

test("does not announce a comment that arrives in front of the reader", async () => {
  const { session } = await openTask(talk(2), { height: 700 });
  await frame();
  const appeared = vi.fn();
  const observer = new MutationObserver(() => {
    if (news()) appeared();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  arrive(session, makeComment({ id: "n-1", body: "Right here.", createdAt: NOW }));
  await waitFor(() => expect(isOnScreen(byText("Right here."))).toBe(true));
  await frame();
  expect(appeared).not.toHaveBeenCalled();
});

test("the page search of the browser opens a comment that is cut", async () => {
  await openTask([makeComment({ id: "c-1", body: LONG })], { height: 500 });
  expect(activity().getByRole("button", { name: "Show all" })).toBeVisible();
  // What the search of a browser does with a match: it scrolls to it, also where nobody else can.
  activity().getByText("Line 27 of the report.").scrollIntoView({ block: "center" });
  await waitFor(() =>
    expect(activity().getByRole("button", { name: "Show less" })).toBeInTheDocument(),
  );
  expect(isOnScreen(activity().getByText("Line 27 of the report."))).toBe(true);
});

test(
  "draws a long discussion in parts, and in the end all of it",
  { timeout: 20_000 },
  async () => {
    const drawn: number[] = [];
    const observer = new MutationObserver(() => {
      const count = document.querySelectorAll("[data-slot='task-comment']").length;
      if (count > 0) drawn.push(count);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    onTestFinished(() => observer.disconnect());
    // `render` waits until all is drawn, and a page does not.
    await openTask(talk(1_000), { height: 700, unhurried: true });
    await waitFor(() => expect(drawn.length).toBeGreaterThan(0));
    expect(drawn[0]).toBeGreaterThan(10);
    expect(drawn[0]).toBeLessThan(60);
    // Reuse the observed count so polling does not walk the entire accessibility tree on every frame.
    await expect.poll(() => drawn.at(-1), { timeout: 15_000 }).toBe(1_000);
    expect(all().map((item) => item.dataset["commentId"])).toEqual(talk(1_000).map(({ id }) => id));
  },
);

const RESOLVED = { resolvedBy: "acc-mei", resolvedByName: "Mei", resolvedAt: NOW };
/** `c-0` with nine replies. */
const oneThread = talk(10, undefined, 10);
const fold = (name: RegExp) => activity().getByRole("button", { name });

test("a link unfolds the resolved thread of its comment, and the reader can fold it again", async () => {
  const { show } = await openTask(oneThread, {
    height: 400,
    resolution: { ...RESOLVED, conclusionId: null },
  });
  expect(all()).toHaveLength(0);

  show({ linked: "c-7" });
  const target = byText("Comment number 7.");
  expect(isOnScreen(target)).toBe(true);
  expect(target).toHaveFocus();
  expect(target).toHaveAttribute("data-lit");
  await userEvent.click(fold(/^Resolved by Mei/));
  expect(all()).toHaveLength(0);
  // The light goes out, and nothing opens again.
  await new Promise((resolve) => setTimeout(resolve, 2_200));
  expect(all()).toHaveLength(0);

  show({ linked: "c-0" });
  expect(byText("Comment number 0.")).toHaveFocus();
});

test("a link into the replies before a conclusion unfolds them, and one to the conclusion does not", async () => {
  const { show } = await openTask(oneThread, {
    height: 400,
    linked: "c-9",
    resolution: { ...RESOLVED, conclusionId: "c-9" },
  });
  expect(byText("Comment number 9.")).toHaveFocus();
  expect(all()).toHaveLength(2);
  expect(fold(/^8 more replies/)).toBeInTheDocument();

  show({ linked: "c-4" });
  expect(byText("Comment number 4.")).toHaveFocus();
  expect(all().map((item) => item.dataset["commentId"])).toEqual(oneThread.map(({ id }) => id));
  expect(fold(/^Hide 8 replies/)).toBeInTheDocument();
});

test("folded threads do not take the room of what the first frame shows", async () => {
  const drawn: number[] = [];
  const observer = new MutationObserver(() => {
    const threads = document.querySelectorAll("[data-slot='task-comment-thread']").length;
    if (threads > 0) drawn.push(threads);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  const long = talk(60, undefined, 60);
  const others = Array.from({ length: 5 }, (_, index) =>
    makeComment({ id: `o-${index}`, body: `Other ${index}.`, createdAt: NOW + index }),
  );
  await openTask([...long, ...others], {
    resolution: { ...RESOLVED, conclusionId: null },
    unhurried: true,
  });
  await waitFor(() => expect(drawn[0]).toBe(6));
});

test("a draft is there on a page that opens at a comment, also in a thread that is folded", async () => {
  const drafts = taskCommentDrafts({
    serviceOrigin: "https://api.sigo.sh",
    workspaceId: WORKSPACE.id,
    accountId: "acc-zio",
  });
  drafts.write(`task:${TASK.id}`, TASK.id, "For the whole Task");
  drafts.write("thread:c-0", TASK.id, "Half a reply");
  await openTask(oneThread, {
    height: 400,
    linked: "c-9",
    resolution: { ...RESOLVED, conclusionId: "c-9" },
  });
  expect(byText("Comment number 9.")).toHaveFocus();
  await waitFor(() =>
    expect(activity().getByRole("textbox", { name: "Add a comment" })).toHaveTextContent(
      "For the whole Task",
    ),
  );
  expect(activity().getByRole("textbox", { name: "Leave a reply\u2026" })).toHaveTextContent(
    "Half a reply",
  );
  expect(byText("Comment number 9.")).toHaveFocus();

  // A refused reply comes back to its field, and the page still does not move.
  const { top } = byText("Comment number 9.").getBoundingClientRect();
  act(() => {
    drafts.giveBack({
      mutationId: "m-1",
      target: "thread:c-0",
      taskId: TASK.id,
      text: "Refused",
      problem: "Not posted.",
    });
  });
  expect(activity().getByText("Not posted.")).toBeInTheDocument();
  await frame();
  expect(Math.abs(byText("Comment number 9.").getBoundingClientRect().top - top)).toBeLessThan(1);
});

test("a link to a reply that is gone leads to its thread, and says why", async () => {
  await openTask(talk(60), { height: 500, linked: "c-40.c-900", synced: true });
  expect(await screen.findByText("This comment was deleted")).toBeVisible();
  const first = byText("Comment number 40.");
  expect(isOnScreen(first)).toBe(true);
  expect(first).toHaveFocus();
  // The light would say that this is the comment.
  expect(first).not.toHaveAttribute("data-lit");
});

test("a link to a thread that is gone leaves the page where it is, and says why", async () => {
  await openTask(talk(60), { height: 500, linked: "c-800.c-900", synced: true });
  expect(await screen.findByText("This comment was deleted")).toBeVisible();
  expect(scroller().scrollTop).toBe(0);
});
