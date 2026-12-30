import type { SubjectUpdate } from "@sigo/comments/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import {
  createSeededSession,
  makeTask,
  makeUpdate,
  NOW,
  renderList,
} from "./task-list-test-fixture.tsx";

const sessions: WorkspaceSyncSession[] = [];

afterEach(() => {
  cleanup();
  for (const session of sessions) session.close();
  sessions.length = 0;
  localStorage.clear();
});

const MINUTE = 60_000;
const TASKS = [
  makeTask({
    id: "safari",
    number: 41,
    title: "Fix Safari pay click",
    statusId: "status_in_review",
  }),
  makeTask({ id: "apple", number: 46, title: "Apple Pay on web checkout" }),
  makeTask({ id: "refund", number: 39, title: "Refund flow", statusId: "status_in_progress" }),
  makeTask({ id: "quiet", number: 12, title: "Nothing happened here" }),
];
const UPDATES = [
  makeUpdate({
    id: "refund",
    at: NOW - 60 * MINUTE,
    news: { via: "Codex", excerpt: "Partial refunds keep the fee." },
  }),
  makeUpdate({
    id: "apple",
    at: NOW - 35 * MINUTE,
    through: 2,
    waiting: { reason: "assignment", since: NOW - 35 * MINUTE },
    news: { kind: "owner" },
  }),
  makeUpdate({
    id: "safari",
    at: NOW - 90 * MINUTE,
    through: 3,
    waiting: { reason: "mention", since: NOW - 90 * MINUTE },
    news: { excerpt: "@Zio does that settle it?" },
  }),
  // Its Task is not on this device.
  makeUpdate({ id: "gone", through: 4 }),
];

async function open(
  updates: readonly SubjectUpdate[] = UPDATES,
  role: "owner" | "guest" = "owner",
) {
  const { session } = await createSeededSession({ tasks: TASKS, updates, role });
  sessions.push(session);
  // The fixture has no Service, so each change stays pending and shows optimistically.
  const mutate = vi.spyOn(session, "mutate");
  const onOpenTask = vi.fn();
  renderList({ session, role, onOpenTask });
  return { mutate, onOpenTask, user: userEvent.setup() };
}

const tab = (name: RegExp) =>
  within(screen.getByRole("navigation", { name: "Views" })).getByRole("button", { name });
const rows = () =>
  [...document.querySelectorAll("[data-slot='task-row']")].map((row) => row.textContent);

it.each(["owner", "guest"] as const)(
  "lists what is new for a %s, who waits for them first, then the newest",
  async (role) => {
    const { user, onOpenTask } = await open(UPDATES, role);
    // The number is the number of rows, so what is not here does not count.
    await user.click(tab(/^Updates, 3 new$/));
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
      "Needs you2",
      "New1",
    ]);
    expect(rows()).toEqual([
      "PAY-46Apple Pay on web checkoutMei gave it to you35m",
      "PAY-41Fix Safari pay clickMei: @Zio does that settle it?1h",
      "PAY-39Refund flowMei via Codex: Partial refunds keep the fee.1h",
    ]);
    expect(screen.getAllByRole("img", { name: "Needs you" })).toHaveLength(2);
    // One order, and nothing to arrange.
    expect(screen.queryByRole("button", { name: "Filter" })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Layout" })).toBeNull();
    await user.keyboard("j{Enter}");
    expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ id: "safari" }));
  },
);

it("reads everything at once and takes it back", async () => {
  const { user, mutate } = await open();
  await user.click(tab(/^Updates/));
  await user.click(screen.getByRole("button", { name: "Mark all as read" }));
  expect(mutate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "comments.markUpdatesRead",
      payload: {
        subjects: ["apple", "safari", "refund"].map((id) => ({ kind: "task", id })),
        through: 3,
      },
    }),
  );
  expect(screen.getByRole("heading", { name: "Nothing new" })).toBeVisible();
  expect(
    screen.getByText("What is new on Tasks and Documents you follow shows up here."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Mark all as read" })).toBeNull();
  expect(tab(/^Updates$/)).toBeVisible();

  const { mutationId } = mutate.mock.lastCall?.[0] ?? {};
  await user.click(screen.getByRole("button", { name: /Undo/ }));
  await waitFor(() => expect(rows()).toHaveLength(3));
  expect(mutate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "comments.undoMarkUpdatesRead",
      payload: { operationId: mutationId },
    }),
  );
});

it("leads back to all Tasks when nothing is new", async () => {
  const { user } = await open([]);
  await user.click(tab(/^Updates$/));
  const page = within(screen.getByRole("region", { name: "Nothing new" }));
  await user.click(page.getByRole("button", { name: "All tasks" }));
  expect(tab(/^All tasks$/)).toHaveAttribute("aria-current", "page");
});

it("writes the title of an unread Task bold in the list and on the board, without a dot", async () => {
  const { user } = await open();
  const title = (text: string) => screen.getByText(text);
  expect(title("Fix Safari pay click")).toHaveClass("font-semibold");
  expect(title("Nothing happened here")).not.toHaveClass("font-semibold");
  expect(screen.getByRole("link", { name: /^PAY-41 .*has updates$/ })).toBeVisible();
  expect(screen.queryByRole("img", { name: "Needs you" })).toBeNull();

  await user.click(screen.getByRole("radio", { name: "Kanban" }));
  await waitFor(() => expect(title("Fix Safari pay click")).toHaveClass("font-bold"));
  expect(title("Nothing happened here")).toHaveClass("font-medium");
});
