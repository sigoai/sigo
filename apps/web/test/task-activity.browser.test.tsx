import { createTestQueryClient } from "@sigo/state/testing";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import type { TaskComment, TaskEvent } from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceRole } from "@sigo/workspaces/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { clearAllTaskCommentDrafts } from "../src/features/tasks/task-comment-drafts.ts";
import { TaskDetailView } from "../src/features/tasks/task-detail-view.tsx";
import {
  MEMBERS,
  NOW,
  WORKSPACE,
  createSeededSession,
  makeComment,
  makeTask,
} from "../src/features/tasks/task-list-test-fixture.tsx";
import { WorkspaceTasksSyncProvider } from "../src/features/tasks/workspace-tasks-sync-context.tsx";

import "../src/styles.css";

// The discussion of a Task on its page (TaskActivity board, decision 0215), with the layout, focus, and
// keys of a browser.

afterEach(() => {
  cleanup();
  clearAllTaskCommentDrafts("https://api.sigo.sh");
});

const MOD = navigator.userAgent.includes("Mac") ? "Meta" : "Control";
const TASK = makeTask({ id: "t-1", title: "Fix Safari pay click", createdBy: "acc-mei" });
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

interface PageProps {
  readonly height?: number;
  readonly width?: number;
  readonly role?: WorkspaceRole;
  readonly offline?: boolean;
  readonly members?: readonly WorkspaceMember[];
  readonly history?: readonly TaskEvent[];
}

async function openTask(comments: readonly TaskComment[], initial: PageProps = {}) {
  const session = await createSeededSession({
    tasks: [TASK],
    comments,
    ...(initial.role && { role: initial.role }),
  });
  onTestFinished(() => session.session.close());
  const client = createTestQueryClient();
  const page = (props: PageProps) => (
    <QueryClientProvider client={client}>
      <WorkspaceTasksSyncProvider
        workspace={{ ...WORKSPACE, role: props.role ?? "owner" }}
        members={props.members ?? MEMBERS}
        currentAccountId="acc-zio"
        sessionOverride={session.session}
        initialOffline={props.offline ?? false}
      >
        <div style={{ display: "flex", height: props.height ?? 700, width: props.width ?? 1100 }}>
          <TaskDetailView
            task={TASK}
            onOpenTask={vi.fn()}
            onCloseTask={vi.fn()}
            now={NOW}
            eventsOverride={props.history ?? []}
          />
        </div>
      </WorkspaceTasksSyncProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(page(initial));
  return {
    ...session,
    show: (props: PageProps) => rerender(page({ ...initial, ...props })),
  };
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

test("has only the field when nothing was said", async () => {
  await openTask([]);
  expect(activity().queryByRole("listitem")).toBeNull();
  expect(activity().queryByRole("button")).toBeNull();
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
  expect(activity().getAllByText("Mei")).toHaveLength(7);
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

const refusal = (mutationId: string, payload: Record<string, string>) => ({
  mutationId,
  type: "tasks.postComment",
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
  emitRejection(refusal("m-1", { id: "a", taskId: "t-1", body: "Refused **words**" }));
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
