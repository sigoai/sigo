import {
  commentThreadsCollectionDescriptor,
  commentsCollectionDescriptor,
} from "@sigo/comments/client";
import type { CommentThread } from "@sigo/comments/contract";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import type { TaskEvent } from "@sigo/tasks/contract";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { clearAllTaskCommentDrafts } from "../src/features/tasks/task-comment-drafts.ts";
import { MEMBERS, NOW, makeComment } from "../src/features/tasks/task-list-test-fixture.tsx";
import { MOD } from "./browser-keys.ts";
import { TASK, openTask } from "./task-activity-fixture.tsx";

import "../src/styles.css";

// The discussion of a Task on its page (TaskActivity board, decision 0215), with the layout, focus, and
// keys of a browser.

afterEach(() => {
  cleanup();
  clearAllTaskCommentDrafts("https://api.sigo.sh");
});

const TALK = [
  makeComment({ id: "c-1", body: "Only Safari 17 is affected." }),
  makeComment({
    id: "c-2",
    threadId: "c-1",
    body: "Confirmed on 17.2 as well.",
    authorId: "acc-zio",
    authorName: "Zio",
    via: "Codex",
    createdAt: NOW - 1_800_000,
  }),
];

function events(count: number): TaskEvent[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `event-${index}`,
    taskId: "t-1",
    kind: "priority_changed" as const,
    actorAccountId: "acc-mei",
    actorName: "Mei",
    // Written by an agent, so that the lines do not fold.
    via: "Codex",
    fromValue: null,
    toValue: "high",
    note: null,
    createdAt: NOW - 7_200_000 + index,
  }));
}

const activity = () => within(screen.getByRole("region", { name: "Activity" }));
const comments = () => activity().getAllByRole("article");
const field = (name = "Add a comment") => activity().getByRole("textbox", { name });
const said = () => comments().map((item) => item.querySelector(".sigo-rich-text")?.textContent);
const top = (element: Element) => Math.round(element.getBoundingClientRect().top);
const scroller = () => screen.getByRole("region", { name: "Task" });
const readingStarts = () => new Promise((resolve) => setTimeout(resolve, 550));

test("shows a thread with its replies in the first frame, and who wrote them", async () => {
  await openTask(TALK, {
    members: MEMBERS.filter(({ accountId }) => accountId !== "acc-mei"),
  });
  const [first, reply] = comments();
  if (!first || !reply) throw new Error("The thread is missing.");
  expect(first).toHaveAccessibleName("Comment by Mei");
  expect(first).toHaveTextContent("MMeiFormer member1hOnly Safari 17 is affected.");
  expect(reply).toHaveAccessibleName("Comment by Zio");
  expect(reply).toHaveTextContent("ZZiovia Codex30mConfirmed on 17.2 as well.");
  expect(reply.getBoundingClientRect().left - first.getBoundingClientRect().left).toBe(28);
  expect(activity().getByRole("button", { name: "Leave a reply…" })).toBeVisible();
  expect(field()).toBeVisible();
});

test("does not call anybody a former member before the members are known", async () => {
  await openTask(TALK, { members: [] });
  expect(comments()[0]).toHaveAccessibleName("Comment by Mei");
  expect(activity().queryByText("Former member")).toBeNull();
});

test("has only the field and `Follow` when nothing was said", async () => {
  await openTask([]);
  expect(activity().queryByRole("listitem")).toBeNull();
  expect(activity().getAllByRole("button")).toEqual([
    activity().getByRole("button", { name: "Follow" }),
  ]);
  expect(field()).toBeVisible();
});

test("posts a comment with the keys, last and at once, and does nothing else with them", async () => {
  const { session } = await openTask(TALK);
  const pageKey = vi.fn();
  window.addEventListener("keydown", pageKey);
  onTestFinished(() => window.removeEventListener("keydown", pageKey));

  await userEvent.click(field());
  await userEvent.keyboard("Ship it");
  pageKey.mockClear();
  await userEvent.keyboard(`{${MOD}>}{Enter}{/${MOD}}`);

  expect(said()).toEqual(["Only Safari 17 is affected.", "Confirmed on 17.2 as well.", "Ship it"]);
  expect(comments()[2]).toHaveTextContent("ZZionowShip it");
  expect(field()).toHaveTextContent("");
  expect(field()).toHaveFocus();
  expect(pageKey.mock.calls.filter(([{ key }]) => key === "Enter")).toEqual([]);
  expect(session.getCollection(tasksCollectionDescriptor).get("t-1")?.statusId).toBe(TASK.statusId);
});

test("lets a Guest reply, and closes the field that was left empty", async () => {
  await openTask(TALK, { role: "guest" });
  await userEvent.click(activity().getByRole("button", { name: "Leave a reply…" }));
  await waitFor(() => expect(field("Leave a reply…")).toHaveFocus());
  await userEvent.keyboard("我可以在 iPad 上测试");
  await userEvent.click(activity().getByRole("button", { name: "Reply" }));
  expect(said()).toEqual([
    "Only Safari 17 is affected.",
    "Confirmed on 17.2 as well.",
    "我可以在 iPad 上测试",
  ]);
  await userEvent.click(field());
  expect(activity().queryByRole("textbox", { name: "Leave a reply…" })).toBeNull();
  expect(activity().getByRole("button", { name: "Leave a reply…" })).toBeVisible();

  await userEvent.click(activity().getByRole("button", { name: "Leave a reply…" }));
  await waitFor(() => expect(field("Leave a reply…")).toHaveFocus());
  await userEvent.keyboard("Not yet");
  await userEvent.click(field());
  expect(field("Leave a reply…")).toHaveTextContent("Not yet");
});

test("says when a comment waits for the connection, and only then", async () => {
  const { show } = await openTask(TALK, { offline: true });
  await userEvent.click(field());
  await userEvent.keyboard("From the train");
  await userEvent.click(activity().getByRole("button", { name: "Comment" }));
  expect(comments().map((item) => item.querySelector("time")?.textContent)).toEqual([
    "1h",
    "30m",
    "Sends when you are online",
  ]);
  show({ offline: false });
  expect(activity().queryByText("Sends when you are online")).toBeNull();
});

test.each([
  ["a long page", 320],
  ["a page that fits the window", 900],
])("keeps a comment in its place when events arrive above it on %s", async (_page, height) => {
  const { show } = await openTask(TALK, { height });
  const comment = comments()[0];
  if (!comment) throw new Error("The comment is missing.");
  if (height < 400) comment.scrollIntoView({ block: "center" });
  await readingStarts();
  const before = top(comment);
  show({ height, history: events(6) });
  expect(activity().getAllByText("set priority to High")).toHaveLength(6);
  expect(comment).toHaveAccessibleName("Comment by Mei");
  await new Promise(requestAnimationFrame);
  expect(top(comment)).toBe(before);
  // Scrolling back shows them: nothing is out of reach.
  scroller().scrollTop = 0;
  expect(top(screen.getByRole("button", { name: TASK.title }))).toBeGreaterThan(0);
});

test("keeps the field in its place when others write above it", async () => {
  const { show } = await openTask(TALK, { height: 320 });
  await userEvent.click(field());
  await userEvent.keyboard("I think");
  const before = top(field());
  show({ history: events(4) });
  await new Promise(requestAnimationFrame);
  expect(top(field())).toBe(before);
  await userEvent.keyboard(" so");
  expect(field()).toHaveTextContent("I think so");
});

const more = (author: string) =>
  activity().getByRole("button", { name: `More actions for the comment by ${author}` });
const toast = () => {
  const notice = document.querySelector<HTMLElement>('[data-slot="task-toast"]');
  if (!notice) throw new Error("There is no notice.");
  return notice;
};
const menuItems = () => screen.getAllByRole("menuitem").map(({ textContent }) => textContent);

test("copies the text of a comment from its menu with the keyboard alone", async () => {
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  onTestFinished(() => writeText.mockRestore());
  await openTask(TALK, { role: "guest" });
  const button = more("Mei");
  expect(getComputedStyle(button).opacity).toBe("0");

  activity().getAllByRole("button", { name: "Leave a reply\u2026" })[0]?.focus();
  await userEvent.keyboard("{Shift>}{Tab}{Tab}{Tab}{/Shift}");
  expect(button).toHaveFocus();
  expect(getComputedStyle(button).opacity).toBe("1");
  await userEvent.keyboard("{Enter}");
  expect(menuItems()).toContain("Copy text");
  await userEvent.keyboard("copy t");
  await waitFor(() => expect(screen.getByRole("menuitem", { name: "Copy text" })).toHaveFocus());
  await userEvent.keyboard("{Enter}");

  expect(writeText).toHaveBeenCalledExactlyOnceWith("Only Safari 17 is affected.");
  await waitFor(() => expect(button).toHaveFocus());
  expect(toast()).toHaveTextContent("Text copied");
});

test("shows the tools of the comment under the pointer, and moves nothing", async () => {
  await openTask(TALK);
  const [first, reply] = comments();
  if (!first || !reply) throw new Error("The thread is missing.");
  const before = top(reply);
  await userEvent.hover(first);
  expect(getComputedStyle(more("Mei")).opacity).toBe("1");
  expect(getComputedStyle(more("Zio")).opacity).toBe("0");
  expect(top(reply)).toBe(before);
  await userEvent.click(more("Mei"));
  expect(menuItems()).toContain("Copy text");
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(more("Mei")).toHaveFocus());
});

async function openMenu(author: string) {
  // While a menu closes, the page behind it is still hidden from assistive technology.
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await userEvent.click(more(author));
  await screen.findByRole("menu");
}

test.each([
  ["owner", ["Copy link", "Copy text", "Resolve thread", "Delete"]],
  ["member", ["Copy link", "Copy text", "Resolve thread"]],
  ["guest", ["Copy link", "Copy text", "Resolve thread"]],
] as const)("offers a %s only what they may do", async (role, others) => {
  await openTask(TALK, { role });
  await openMenu("Mei");
  expect(menuItems()).toEqual(others);
  await userEvent.keyboard("{Escape}");
  await openMenu("Zio");
  expect(menuItems()).toEqual([
    "Edit",
    "Copy link",
    "Copy text",
    "Resolve with this reply",
    "Delete",
  ]);
});

test("edits a comment with the keyboard alone and says when it was edited", async () => {
  await openTask(TALK, { role: "guest" });
  expect(activity().queryByText("Edited")).toBeNull();
  more("Zio").focus();
  await userEvent.keyboard("{Enter}");
  await screen.findByRole("menu");
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(field("Edit comment")).toHaveFocus());
  expect(field("Edit comment")).toHaveTextContent("Confirmed on 17.2 as well.");
  await userEvent.keyboard(` And 17.3.{${MOD}>}{Enter}{/${MOD}}`);

  expect(said()).toEqual(["Only Safari 17 is affected.", "Confirmed on 17.2 as well. And 17.3."]);
  expect(more("Zio")).toHaveFocus();
  expect(within(comments()[1]!).getByText("Edited")).toHaveAttribute(
    "title",
    expect.stringMatching(/^Edited /),
  );
});

test("keeps what is being edited apart from the comment until it is saved or canceled", async () => {
  const { reopen } = await openTask(TALK);
  await openMenu("Zio");
  await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
  await waitFor(() => expect(field("Edit comment")).toHaveFocus());
  await userEvent.keyboard(" Not sure");
  expect(field()).toHaveTextContent("");

  reopen();
  expect(field("Edit comment")).toHaveTextContent("Confirmed on 17.2 as well. Not sure");
  expect(field("Edit comment")).not.toHaveFocus();
  await userEvent.click(activity().getByRole("button", { name: "Cancel" }));
  expect(said()[1]).toBe("Confirmed on 17.2 as well.");
  expect(more("Zio")).toHaveFocus();
  expect(activity().queryByText("Edited")).toBeNull();

  reopen();
  expect(activity().queryByRole("textbox", { name: "Edit comment" })).toBeNull();
  // An edit that changed nothing closes with the focus.
  await openMenu("Zio");
  await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
  await waitFor(() => expect(field("Edit comment")).toHaveFocus());
  await userEvent.click(field());
  expect(activity().queryByRole("textbox", { name: "Edit comment" })).toBeNull();
});

test("lets an emptied edit stay empty, and does not save it", async () => {
  await openTask(TALK);
  await openMenu("Zio");
  await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
  await waitFor(() => expect(field("Edit comment")).toHaveFocus());
  await userEvent.keyboard(`{${MOD}>}a{/${MOD}}{Backspace}`);
  expect(field("Edit comment")).toHaveTextContent("");
  expect(activity().getByRole("button", { name: "Save" })).toBeDisabled();
});

test("deletes without asking and brings it back with Undo and with the keys", async () => {
  await openTask([
    ...TALK,
    makeComment({ id: "c-3", body: "Mine", authorId: "acc-ken", authorName: "Ken" }),
  ]);
  await openMenu("Mei");
  await userEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(activity().getByText("Comment deleted")).toBeVisible();
  expect(said()).toEqual(["Confirmed on 17.2 as well.", "Mine"]);
  expect(toast().textContent).toMatch(/^Comment deletedUndo/);

  await openMenu("Zio");
  await userEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  // Nothing is left of a thread in which nobody says anything.
  expect(activity().queryByText("Comment deleted")).toBeNull();
  expect(said()).toEqual(["Mine"]);

  await userEvent.click(within(toast()).getByRole("button", { name: /Undo/ }));
  expect(said()).toEqual(["Confirmed on 17.2 as well.", "Mine"]);
  await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
  expect(said()).toEqual(["Only Safari 17 is affected.", "Confirmed on 17.2 as well.", "Mine"]);
});

test("lets a Guest undo the deletion of their own comment", async () => {
  await openTask(TALK, { role: "guest" });
  more("Zio").focus();
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(screen.getByRole("menuitem", { name: "Edit" })).toHaveFocus());
  await userEvent.keyboard("{End}");
  await waitFor(() => expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveFocus());
  await userEvent.keyboard("{Enter}");
  expect(said()).toEqual(["Only Safari 17 is affected."]);
  await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
  expect(said()).toEqual(["Only Safari 17 is affected.", "Confirmed on 17.2 as well."]);
});

const REPLIES = [
  ...TALK,
  makeComment({
    id: "c-3",
    threadId: "c-1",
    body: "17.1 works, so we fix all of 17.",
    createdAt: NOW - 1_200_000,
  }),
  makeComment({
    id: "c-4",
    threadId: "c-1",
    body: "Thanks.",
    authorId: "acc-sam",
    authorName: "Sam Guest",
    createdAt: NOW - 600_000,
  }),
];
const BY_MEI = { resolvedBy: "acc-mei", resolvedByName: "Mei", resolvedAt: NOW - 60_000 };

const said1 = "Only Safari 17 is affected.";
const everything = [
  said1,
  "Confirmed on 17.2 as well.",
  "17.1 works, so we fix all of 17.",
  "Thanks.",
];
const line = () => activity().getByRole("button", { name: /Resolved/ });

async function choose(comment: number, item: string) {
  const article = comments()[comment];
  if (!article) throw new Error("The comment is missing.");
  await userEvent.click(within(article).getByRole("button", { name: /^More actions/ }));
  await userEvent.click(screen.getByRole("menuitem", { name: item }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

function changeThread(
  { session }: Awaited<ReturnType<typeof openTask>>,
  resolution: CommentThread["resolution"],
) {
  session
    .getPartition("t-1")
    .getCollection(commentThreadsCollectionDescriptor)
    .applyOptimisticUpsert(crypto.randomUUID(), {
      id: "c-1",
      subject: { kind: "task", id: "t-1" },
      resolution,
    });
}

test("folds a resolved thread to one line that says what it was about", async () => {
  await openTask(REPLIES, { resolution: { ...BY_MEI, conclusionId: null } });
  expect(activity().queryByRole("article")).toBeNull();
  expect(line()).toHaveTextContent("MeiOnly Safari 17 is affected.Resolved, 3 replies");
  expect(line()).toHaveAttribute("title", "Resolved by Mei");
  expect(line().getBoundingClientRect().height).toBe(34);
  expect(activity().queryByRole("button", { name: "Leave a reply\u2026" })).toBeNull();

  await userEvent.click(line());
  expect(said()).toEqual(everything);
  expect(line()).toHaveAttribute("aria-expanded", "true");
  expect(line()).toHaveFocus();
  expect(activity().getByRole("button", { name: "Leave a reply\u2026" })).toBeVisible();
  await userEvent.click(line());
  expect(activity().queryByRole("article")).toBeNull();
});

test("shows the first comment and the conclusion, with the other replies folded between them", async () => {
  await openTask(REPLIES, { resolution: { ...BY_MEI, conclusionId: "c-3" } });
  expect(said()).toEqual([said1, "17.1 works, so we fix all of 17."]);
  expect(comments()[1]).toHaveTextContent("MMeiConclusion20m17.1 works, so we fix all of 17.");
  const between = activity().getByRole("button", { name: "2 more replies" });
  expect(top(between)).toBeGreaterThan(top(comments()[0]!));
  expect(top(between)).toBeLessThan(top(comments()[1]!));

  await userEvent.click(between);
  expect(said()).toEqual(everything);
  expect(activity().getAllByText("Conclusion")).toHaveLength(1);
  await userEvent.click(activity().getByRole("button", { name: "Hide 2 replies" }));
  expect(said()).toHaveLength(2);
});

test("lets a Guest resolve a thread, undo it, and open it again", async () => {
  await openTask(REPLIES, { role: "guest" });
  await choose(0, "Resolve thread");
  expect(activity().queryByRole("article")).toBeNull();
  await waitFor(() => expect(line()).toHaveFocus());
  expect(screen.getByText("Thread resolved")).toBeVisible();

  await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
  expect(said()).toEqual(everything);
  expect(activity().queryByText(/Resolved/)).toBeNull();

  await choose(0, "Resolve thread");
  await userEvent.click(line());
  await choose(2, "Reopen thread");
  expect(activity().queryByRole("button", { name: /Resolved/ })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /Undo/ }));
  expect(line()).toHaveTextContent("MeiOnly Safari 17 is affected.Resolved, 3 replies");
});

test("takes another reply as the conclusion, and undoes that", async () => {
  await openTask(REPLIES);
  await choose(1, "Resolve with this reply");
  expect(said()).toEqual([said1, "Confirmed on 17.2 as well."]);
  await userEvent.click(activity().getByRole("button", { name: "2 more replies" }));
  await choose(2, "Resolve with this reply");
  expect(said()).toEqual([said1, "17.1 works, so we fix all of 17."]);
  expect(screen.getByText("Conclusion changed")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: /Undo/ }));
  expect(said()).toEqual([said1, "Confirmed on 17.2 as well."]);
});

test("does not undo over what came since", async () => {
  await openTask(REPLIES, { resolution: { ...BY_MEI, conclusionId: "c-3" } });
  await choose(0, "Reopen thread");
  await userEvent.click(activity().getByRole("button", { name: "Leave a reply\u2026" }));
  await waitFor(() => expect(field("Leave a reply\u2026")).toHaveFocus());
  await userEvent.keyboard("Not on the iPad");
  await userEvent.click(activity().getByRole("button", { name: "Reply" }));
  await userEvent.click(screen.getByRole("button", { name: /Undo/ }));
  expect(said()).toEqual([...everything, "Not on the iPad"]);
  expect(screen.getByText("Not undone")).toBeVisible();
});

test("opens a resolved thread when a reply is written in it", async () => {
  await openTask(REPLIES, { resolution: { ...BY_MEI, conclusionId: null } });
  await userEvent.click(line());
  await userEvent.click(activity().getByRole("button", { name: "Leave a reply\u2026" }));
  await waitFor(() => expect(field("Leave a reply\u2026")).toHaveFocus());
  await userEvent.keyboard("One more thing");
  await userEvent.click(activity().getByRole("button", { name: "Reply" }));
  expect(said()).toEqual([...everything, "One more thing"]);
  expect(activity().queryByRole("button", { name: /Resolved/ })).toBeNull();
});

test("does not fold a thread under a person who reads or writes in it", async () => {
  const page = await openTask(REPLIES, { height: 320 });
  await userEvent.click(activity().getByRole("button", { name: "Leave a reply\u2026" }));
  await waitFor(() => expect(field("Leave a reply\u2026")).toHaveFocus());
  await userEvent.keyboard("I think");
  await readingStarts();
  const before = top(field("Leave a reply\u2026"));
  changeThread(page, { ...BY_MEI, conclusionId: null });
  await waitFor(() => expect(line()).toHaveTextContent("Resolved by Mei"));
  expect(said()).toEqual(everything);
  expect(top(field("Leave a reply\u2026"))).toBe(before);
  await userEvent.keyboard(" so");
  expect(field("Leave a reply\u2026")).toHaveTextContent("I think so");
});

test("stays resolved without a conclusion when the conclusion is deleted", async () => {
  const gone = REPLIES.filter(({ id }) => id !== "c-3");
  const [first] = REPLIES;
  if (!first) throw new Error("The thread is missing.");
  gone.push({ ...first, id: "c-3", threadId: "c-1", body: null, deletedAt: NOW });
  await openTask(gone, { resolution: { ...BY_MEI, conclusionId: "c-3" } });
  expect(line()).toHaveTextContent("MeiOnly Safari 17 is affected.Resolved, 2 replies");
  expect(activity().queryByText("Conclusion")).toBeNull();
});

const refusal = (mutationId: string, payload: Record<string, unknown>) => ({
  mutationId,
  type: "comments.post",
  payload,
  code: "INVALID_MUTATION" as const,
  reason: "No",
});

test("has every half-written text again after the page was closed", async () => {
  await openTask(TALK);
  await userEvent.click(field());
  await userEvent.keyboard("On the Task");
  await userEvent.click(activity().getByRole("button", { name: "Leave a reply…" }));
  await waitFor(() => expect(field("Leave a reply…")).toHaveFocus());
  await userEvent.keyboard("To the thread");
  cleanup();

  await openTask(TALK);
  expect(field()).toHaveTextContent("On the Task");
  expect(field("Leave a reply…")).toHaveTextContent("To the thread");
  expect(document.body).toHaveFocus();

  // The field stays with the person who empties it, and goes when they leave.
  await userEvent.click(field("Leave a reply…"));
  await userEvent.keyboard(`{${MOD}>}a{/${MOD}}{Backspace}`);
  expect(field("Leave a reply…")).toHaveFocus();
  await userEvent.click(field());
  expect(activity().getByRole("button", { name: "Leave a reply…" })).toBeVisible();
});

test("gives a refused text back before what is being typed, and leaves the caret there", async () => {
  const { emitRejection } = await openTask(TALK);
  await userEvent.click(field());
  await userEvent.keyboard("I think ");
  emitRejection(
    refusal("m-1", { id: "a", subject: { kind: "task", id: "t-1" }, body: "Refused **words**" }),
  );
  await waitFor(() => expect(field().textContent).toContain("Refused words"));
  await userEvent.keyboard("so");
  expect([...field().querySelectorAll("p")].map((line) => line.textContent)).toEqual([
    "Refused words",
    "I think so",
  ]);
  expect(field().querySelector("strong")).toHaveTextContent("words");
  expect(activity().getByRole("alert")).toHaveTextContent(
    "Not posted. Sigo could not save it. Your text is still here.",
  );
  // The page of the Task says it at the field, not a second time in a notice.
  expect(screen.queryByText("Your comment was not posted")).toBeNull();
  expect(activity().queryByRole("button", { name: "Retry" })).toBeNull();
  expect(comments()).toHaveLength(2);

  await userEvent.keyboard(`{${MOD}>}{Enter}{/${MOD}}`);
  expect(said()[2]).toMatch(/^Refused words\s*I think so$/);
  expect(field()).toHaveTextContent("");
  expect(activity().queryByRole("alert")).toBeNull();
});

test("opens the field of a thread for a reply that was refused", async () => {
  const { emitRejection } = await openTask(TALK);
  await userEvent.click(field());
  emitRejection(refusal("m-1", { id: "a", threadId: "c-1", body: "Refused reply" }));
  await waitFor(() => expect(field("Leave a reply…")).toHaveTextContent("Refused reply"));
  expect(field()).toHaveFocus();
  expect(field()).toHaveTextContent("");
});

test("offers the text of a reply whose discussion nobody knows, until it is copied", async () => {
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error());
  onTestFinished(() => writeText.mockRestore());
  const { emitRejection, session } = await openTask(TALK);
  emitRejection({
    ...refusal("m-1", { id: "a", threadId: "gone", body: "Refused reply" }),
    code: "NOT_FOUND",
  });
  expect(await screen.findByText("Your comment was not posted")).toBeVisible();
  expect(toast().textContent).toContain("The discussion is not here any more.");
  const copy = within(toast()).getByRole("button", { name: "Copy text" });
  await userEvent.click(copy);
  expect(await session.listArchivedMutations?.()).toHaveLength(1);
  expect(copy).toBeVisible();

  writeText.mockResolvedValue();
  await userEvent.click(copy);
  expect(await screen.findByText("Comment copied")).toBeVisible();
  expect(writeText).toHaveBeenLastCalledWith("Refused reply");
  await waitFor(async () => expect(await session.listArchivedMutations?.()).toEqual([]));
});

test("opens the edit again with the text that was refused, and says why", async () => {
  const { emitRejection } = await openTask(TALK);
  const payload = { id: "c-2", body: "Better words" };
  emitRejection({ ...refusal("m-1", payload), type: "comments.edit" });
  await waitFor(() => expect(field("Edit comment")).toHaveTextContent("Better words"));
  expect(activity().getByRole("alert")).toHaveTextContent(
    "Not saved. Sigo could not save it. Your text is still here.",
  );
  await userEvent.click(activity().getByRole("button", { name: "Save" }));
  expect(said()[1]).toBe("Better words");
});

test("keeps the reply that is being written in sight when its thread is folded", async () => {
  await openTask(REPLIES);
  await userEvent.click(activity().getByRole("button", { name: "Leave a reply\u2026" }));
  await waitFor(() => expect(field("Leave a reply\u2026")).toHaveFocus());
  await userEvent.keyboard("Half a thought");
  await choose(0, "Resolve thread");
  expect(activity().queryByRole("article")).toBeNull();
  expect(field("Leave a reply\u2026")).toBeVisible();
  expect(field("Leave a reply\u2026")).toHaveTextContent("Half a thought");
  cleanup();

  await openTask(REPLIES, { resolution: { ...BY_MEI, conclusionId: null } });
  expect(activity().queryByRole("article")).toBeNull();
  expect(field("Leave a reply\u2026")).toHaveTextContent("Half a thought");
  cleanup();

  // Folded around a conclusion too, and posting it opens the thread.
  await openTask(REPLIES, { resolution: { ...BY_MEI, conclusionId: "c-3" } });
  expect(said()).toEqual([said1, "17.1 works, so we fix all of 17."]);
  expect(field("Leave a reply\u2026")).toHaveTextContent("Half a thought");
  await userEvent.click(activity().getByRole("button", { name: "Reply" }));
  expect(said()).toEqual([...everything, "Half a thought"]);
  expect(activity().queryByText("Conclusion")).toBeNull();
});

test("keeps an edit in sight when its thread is folded, also one that was refused", async () => {
  const { emitRejection } = await openTask(REPLIES, {
    resolution: { ...BY_MEI, conclusionId: null },
  });
  expect(activity().queryByRole("article")).toBeNull();
  const payload = { id: "c-2", body: "Better words" };
  emitRejection({ ...refusal("m-1", payload), type: "comments.edit" });
  await waitFor(() => expect(field("Edit comment")).toHaveTextContent("Better words"));
  expect(comments()).toHaveLength(1);
  expect(activity().getByRole("alert").textContent).toContain("Your text is still here.");
  cleanup();

  // Folded around a conclusion, it no longer counts as hidden.
  await openTask(REPLIES, { resolution: { ...BY_MEI, conclusionId: "c-3" } });
  expect(comments()).toHaveLength(3);
  expect(field("Edit comment")).toHaveTextContent("Better words");
  expect(activity().getByRole("button", { name: "1 more reply" })).toBeVisible();
  await userEvent.click(activity().getByRole("button", { name: "Cancel" }));
  expect(said()).toEqual([said1, "17.1 works, so we fix all of 17."]);
});

test("takes the conclusion away with its comment, and brings both back", async () => {
  await openTask(REPLIES, { resolution: { ...BY_MEI, conclusionId: "c-3" } });
  await choose(1, "Delete");
  expect(line()).toHaveTextContent("MeiOnly Safari 17 is affected.Resolved, 2 replies");
  expect(activity().queryByText("Conclusion")).toBeNull();
  await userEvent.click(within(toast()).getByRole("button", { name: /Undo/ }));
  expect(said()).toEqual([said1, "17.1 works, so we fix all of 17."]);
  expect(activity().getByText("Conclusion")).toBeVisible();
});

test("shows what was being written in a thread or an edit that somebody deleted", async () => {
  const { session } = await openTask(TALK, { synced: true });
  await openMenu("Zio");
  await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
  await waitFor(() => expect(field("Edit comment")).toHaveFocus());
  await userEvent.keyboard(" My edit");
  await userEvent.click(activity().getByRole("button", { name: "Leave a reply\u2026" }));
  await waitFor(() => expect(field("Leave a reply\u2026")).toHaveFocus());
  await userEvent.keyboard("My reply");
  expect(activity().queryByText(/was not/)).toBeNull();

  for (const id of ["c-1", "c-2"])
    session
      .getPartition("t-1")
      .getCollection(commentsCollectionDescriptor)
      .applyOptimisticDelete("gone", id);
  session
    .getPartition("t-1")
    .getCollection(commentThreadsCollectionDescriptor)
    .applyOptimisticDelete("gone", "c-1");
  const edit = await activity().findByRole("region", { name: "Your edit was not saved" });
  const reply = activity().getByRole("region", { name: "Your comment was not posted" });
  expect(edit.textContent).toContain("Confirmed on 17.2 as well. My edit");
  expect(reply.textContent).toContain("My reply");
  expect(within(reply).getByRole("button", { name: "Copy text" })).toBeVisible();
  await userEvent.click(within(reply).getByRole("button", { name: "Discard" }));
  expect(activity().queryByText("My reply")).toBeNull();
  expect(edit).toBeVisible();
});
