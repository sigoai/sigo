import { DEFAULT_TASK_VIEW_DEFINITION, type TaskViewRow } from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import {
  createSeededSession,
  makeLabel,
  makeTask,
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

const TASKS = [
  makeTask({ id: "bug", title: "Broken refund", labelIds: ["bug"], priority: "high" }),
  makeTask({
    id: "mine",
    title: "My launch note",
    assignee: { kind: "member", accountId: "acc-zio" },
    priority: "low",
  }),
  makeTask({ id: "idea", title: "Dark receipts", statusId: "status_backlog" }),
];

function makeView(change: Partial<TaskViewRow> & Pick<TaskViewRow, "id" | "name">): TaskViewRow {
  return {
    visibility: "workspace",
    definition: DEFAULT_TASK_VIEW_DEFINITION,
    sortKey: "V",
    createdBy: "acc-zio",
    updatedBy: "acc-zio",
    createdAt: NOW,
    updatedAt: NOW,
    ...change,
  };
}

const BUGS = makeView({
  id: "bugs",
  name: "Open bugs",
  definition: {
    ...DEFAULT_TASK_VIEW_DEFINITION,
    filters: { labels: { any: ["bug"], all: [], none: [] } },
  },
});

async function open(views: readonly TaskViewRow[], role: "owner" | "guest" = "owner") {
  const { session } = await createSeededSession({
    tasks: TASKS,
    labels: [makeLabel("bug", "Bug")],
    views,
    role,
  });
  sessions.push(session);
  // The fixture has no Service, so each change stays pending and shows optimistically.
  const mutate = vi.spyOn(session, "mutate");
  renderList({ session, role });
  return { session, mutate, user: userEvent.setup() };
}

const views = () => within(screen.getByRole("navigation", { name: "Views" }));
const tab = (name: string) => views().getByRole("button", { name });

it("opens each View with its own Tasks and says what a saved one filters by", async () => {
  const { user } = await open([BUGS]);
  expect(tab("All tasks")).toHaveAttribute("aria-current", "page");
  await user.click(tab("My tasks"));
  expect(screen.getByText("My launch note")).toBeVisible();
  expect(screen.queryByText("Broken refund")).toBeNull();
  expect(screen.queryByRole("toolbar", { name: "Filters" })).toBeNull();
  await user.click(tab("Backlog"));
  expect(screen.getByText("Dark receipts")).toBeVisible();
  expect(screen.queryByText("My launch note")).toBeNull();

  await user.click(tab("Open bugs"));
  expect(screen.getByText("Broken refund")).toBeVisible();
  expect(screen.queryByText("Dark receipts")).toBeNull();
  expect(screen.getByRole("button", { name: "Labels any of Bug" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
});

it("keeps changes to a View on this device until they are reset or saved", async () => {
  const { user, mutate, session } = await open([BUGS]);
  await user.click(tab("Open bugs"));
  await user.click(screen.getByRole("radio", { name: "Kanban" }));
  expect(mutate).not.toHaveBeenCalled();

  cleanup();
  renderList({ session });
  expect(tab("Open bugs")).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("radio", { name: "Kanban" })).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Reset" }));
  expect(screen.getByRole("radio", { name: "List" })).toBeChecked();

  await user.click(screen.getByRole("radio", { name: "Kanban" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(mutate).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "taskViews.update",
      payload: { id: "bugs", definition: { ...BUGS.definition, layout: "kanban" } },
    }),
  );
  expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  expect(screen.getByRole("radio", { name: "Kanban" })).toBeChecked();

  await user.click(screen.getByRole("button", { name: /Undo/ }));
  expect(screen.getByRole("radio", { name: "List" })).toBeChecked();
});

it("saves what is on the screen as a new private View and leaves the old one as it was", async () => {
  const { user, mutate } = await open([]);
  await user.click(screen.getByRole("radio", { name: "Kanban" }));
  await user.click(screen.getByRole("button", { name: "Save as View…" }));
  const form = within(await screen.findByRole("dialog", { name: "New View" }));
  expect(form.getByRole("button", { name: "Create View" })).toBeDisabled();
  expect(form.getByRole("radio", { name: "Only me" })).toBeChecked();
  await user.type(form.getByRole("textbox", { name: "Name" }), "  My board {Enter}");

  expect(mutate).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "taskViews.create",
      payload: expect.objectContaining({
        name: "My board",
        visibility: "private",
        definition: { ...DEFAULT_TASK_VIEW_DEFINITION, layout: "kanban" },
      }),
    }),
  );
  await waitFor(() => expect(tab("My board, only you")).toHaveAttribute("aria-current", "page"));
  await user.click(tab("All tasks"));
  expect(screen.getByRole("radio", { name: "List" })).toBeChecked();
});

it("renames, shares, moves and deletes a View from its tab, with Undo", async () => {
  const second = makeView({ id: "second", name: "Second", sortKey: "k", createdBy: "acc-mei" });
  const { user, mutate } = await open([BUGS, second]);
  const run = async (item: string) => {
    await user.click(views().getByRole("button", { name: /^Actions for/ }));
    await user.click(await screen.findByRole("menuitem", { name: item }));
  };
  await user.click(tab("Second"));
  await run("Edit View…");
  let form = within(await screen.findByRole("dialog", { name: "Edit View" }));
  // Someone else shared this View, so it cannot be taken away from the others.
  expect(form.getByRole("radio", { name: "Only me" })).toBeDisabled();
  await user.click(form.getByRole("button", { name: "Cancel" }));

  await user.click(tab("Open bugs"));
  await run("Edit View…");
  form = within(await screen.findByRole("dialog", { name: "Edit View" }));
  await user.clear(form.getByRole("textbox", { name: "Name" }));
  await user.type(form.getByRole("textbox", { name: "Name" }), "Bugs");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(mutate).toHaveBeenLastCalledWith(
    expect.objectContaining({ payload: { id: "bugs", name: "Bugs" } }),
  );

  await run("Move right");
  expect(
    views()
      .getAllByRole("button")
      .map(({ textContent }) => textContent),
  ).toEqual(["All tasks", "My tasks", "Active", "Backlog", "Updates", "Second", "Bugs", "", ""]);

  await run("Delete View");
  expect(tab("All tasks")).toHaveAttribute("aria-current", "page");
  expect(views().queryByRole("button", { name: "Bugs" })).toBeNull();
  await user.click(screen.getByRole("button", { name: /Undo/ }));
  expect(tab("Bugs")).toHaveAttribute("aria-current", "page");
});

it("names a whole status category that a saved View filters by", async () => {
  const active = makeView({
    id: "sprint",
    name: "Sprint",
    definition: { ...DEFAULT_TASK_VIEW_DEFINITION, filters: { categories: ["backlog"] } },
  });
  const { user } = await open([active]);
  await user.click(tab("Sprint"));
  expect(screen.getByRole("button", { name: "Status Backlog" })).toBeVisible();
  expect(screen.queryByText("Broken refund")).toBeNull();
});

it("lets a Guest open and adjust Views without a way to change them", async () => {
  const { user } = await open([BUGS], "guest");
  expect(views().queryByRole("button", { name: "My tasks" })).toBeNull();
  expect(views().queryByRole("button", { name: "New View" })).toBeNull();
  await user.click(tab("Open bugs"));
  expect(views().queryByRole("button", { name: /^Actions for/ })).toBeNull();
  await user.click(screen.getByRole("radio", { name: "Kanban" }));
  expect(screen.getByRole("button", { name: "Reset" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});

it("shows no Task and says why when the label of a View was deleted", async () => {
  const gone = makeView({
    id: "gone",
    name: "Gone",
    definition: {
      ...DEFAULT_TASK_VIEW_DEFINITION,
      filters: { labels: { any: ["deleted"], all: [], none: [] } },
    },
  });
  const { user } = await open([gone]);
  await user.click(tab("Gone"));
  expect(screen.getByText("This View looks for a deleted label")).toBeVisible();
  expect(screen.getByRole("button", { name: "Labels any of Deleted label" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.getByText("Broken refund")).toBeVisible();
});
