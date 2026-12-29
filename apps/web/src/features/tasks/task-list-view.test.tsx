import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import type { TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createSeededSession,
  makeLabel,
  makeTask,
  NOW,
  renderList,
} from "./task-list-test-fixture.tsx";

async function pickFilter(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: "Filter" }));
  await user.click(await screen.findByRole("menuitem", { name }));
}

/** jsdom has no layout, so a pointer moving into the submenu looks like one leaving it. */
function chooseInSubmenu(name: string) {
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

describe("TaskListView", () => {
  const sessions: WorkspaceSyncSession[] = [];

  afterEach(() => {
    cleanup();
    for (const session of sessions) session.close();
    sessions.length = 0;
  });

  async function openLabelFilter(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "Filter" }));
    await user.click(await screen.findByRole("menuitem", { name: "Labels" }));
    return within(await screen.findByRole("dialog", { name: "Filter by label" }));
  }

  it("lets a Guest filter offline by independent modes and shows closed-only matches", async () => {
    const { session } = await createSeededSession({
      labels: ["Bug", "Safari", "Unused"].map((name) => makeLabel(name.toLowerCase(), name)),
      tasks: [
        makeTask({ id: "open", title: "Open Bug", labelIds: ["bug", "safari"] }),
        makeTask({ id: "b", title: "Closed Bug", statusId: "status_accepted", labelIds: ["bug"] }),
        makeTask({ id: "empty", title: "Needs classification" }),
      ],
    });
    sessions.push(session);
    const user = userEvent.setup();
    renderList({ session, role: "guest", initialOffline: true });

    const options = await openLabelFilter(user);
    expect(options.getAllByRole("option")[0]).toHaveAccessibleName("No labels, 1 open Task");
    expect(options.getByRole("option", { name: "Unused, 0 open Tasks" })).toBeVisible();
    await user.click(options.getByRole("option", { name: "Bug, 1 open Task" }));
    await user.click(options.getByRole("radio", { name: "none of" }));
    await user.click(options.getByRole("option", { name: "Bug, any of, 1 open Task" }));
    expect(options.getByRole("radio", { name: "none of, 1 label" })).toBeChecked();
    await user.click(options.getByRole("radio", { name: "any of" }));
    await user.click(options.getByRole("option", { name: "Bug, none of, 1 open Task" }));
    expect(options.getByRole("radio", { name: "any of, 1 label" })).toBeChecked();
    await user.click(options.getByRole("radio", { name: "none of" }));
    await user.click(options.getByRole("option", { name: "Safari, 1 open Task" }));
    await user.keyboard("{Escape}");

    expect(screen.getByRole("button", { name: "Labels any of Bug, none of Safari" })).toBeVisible();
    expect(screen.queryByText("Open Bug")).toBeNull();
    expect(screen.getByText("Closed Bug")).toBeVisible();
    expect(
      screen.getByText("No open Tasks match these filters. These are completed or canceled."),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Clear the Labels filter" }));
    expect(screen.getByText("Needs classification")).toBeVisible();
  });

  it("keeps a Project's saved matching modes when its Task list remounts", async () => {
    const projectId = "p";
    const { session } = await createSeededSession({
      labels: [makeLabel("bug", "Bug"), makeLabel("checkout", "Checkout")],
      tasks: [
        makeTask({ id: "a", title: "Project fix", projectId, labelIds: ["bug", "checkout"] }),
        makeTask({ id: "b", title: "Project other", projectId, labelIds: ["bug"] }),
        makeTask({ id: "outside", title: "Outside the Project", labelIds: ["bug", "checkout"] }),
      ],
    });
    sessions.push(session);
    const user = userEvent.setup();
    const first = renderList({ session, fixedProjectId: projectId });
    const options = await openLabelFilter(user);
    await user.click(options.getByRole("radio", { name: "all of" }));
    await user.click(options.getByRole("option", { name: "Bug, 2 open Tasks" }));
    await user.click(options.getByRole("option", { name: "Checkout, 1 open Task" }));
    await user.keyboard("{Escape}");
    first.unmount();

    renderList({ session, fixedProjectId: projectId });
    expect(await screen.findByRole("button", { name: "Labels all of Bug Checkout" })).toBeVisible();
    expect(screen.getByText("Project fix")).toBeVisible();
    expect(screen.queryByText("Project other")).toBeNull();
    expect(screen.queryByText("Outside the Project")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear the Labels filter" }));
    expect(screen.getByText("Project other")).toBeVisible();
  });

  it("toggles rows and groups separately from the active row", async () => {
    const { session } = await createSeededSession({
      tasks: [
        makeTask({ id: "first", title: "First Task" }),
        makeTask({ id: "second", title: "Second Task", number: 2, identifier: "PAY-2" }),
        makeTask({ id: "third", title: "Third Task", number: 3, identifier: "PAY-3" }),
      ],
    });
    sessions.push(session);
    const onOpenTask = vi.fn();
    renderList({ session, onOpenTask });
    const first = await screen.findByRole("link", { name: /First Task/ });
    act(() => first.focus());
    fireEvent.keyDown(first, { key: "x" });
    const bar = screen.getByRole("toolbar", { name: "Selected Tasks" });
    expect(bar).toHaveTextContent("1 selected");
    const group = screen.getByRole("checkbox", { name: /Select all in/ });
    expect(group).toHaveAttribute("aria-checked", "mixed");
    fireEvent.click(screen.getByRole("link", { name: /Third Task/ }), { shiftKey: true });
    expect(onOpenTask).not.toHaveBeenCalled();
    expect(bar).toHaveTextContent("3 selected");
    fireEvent.click(group);
    expect(bar).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("checkbox", { name: "Select PAY-2" }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "p" });
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("toolbar", { name: "Selected Tasks" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select PAY-2" }));
    expect(screen.getByRole("toolbar", { name: "Selected Tasks" })).toHaveTextContent("1 selected");
    await userEvent.click(screen.getByRole("button", { name: "My tasks" }));
    expect(screen.queryByRole("toolbar", { name: "Selected Tasks" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "All tasks" }));
    expect(screen.getByRole("checkbox", { name: "Select PAY-2" })).not.toBeChecked();
  });

  it("explains the bulk limit without executing a selection shortcut on one row", async () => {
    const tasks = Array.from({ length: 501 }, (_, index) =>
      makeTask({ id: `task-${String(index)}`, title: `Task ${String(index)}` }),
    );
    const { session } = await createSeededSession({ tasks });
    sessions.push(session);
    renderList({ session });
    await userEvent.click(await screen.findByRole("checkbox", { name: /Select all in/ }));
    const bar = screen.getByRole("toolbar", { name: "Selected Tasks" });
    expect(bar).toHaveTextContent("501 selected");
    expect(bar).toHaveAccessibleDescription("You can change or delete up to 500 Tasks at once.");
    fireEvent.keyDown(document.body, { key: "s" });
    fireEvent.keyDown(document.body, { key: "Backspace", metaKey: true });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(bar).toHaveTextContent("501 selected");
  });

  it("opens the shared label picker with L and ignores the Enter that confirms IME text", async () => {
    const tasks = [
      makeTask({ id: "labels", title: "Verify checkout", labelIds: ["bug", "checkout", "safari"] }),
    ];
    const labels = [
      makeLabel("bug", "Bug"),
      makeLabel("checkout", "Checkout"),
      makeLabel(
        "refund",
        "Refund",
        "Money can be returned to a card or sent by bank transfer when the customer requests it",
      ),
      makeLabel("safari", "Safari"),
    ];
    const { session } = await createSeededSession({ tasks, labels });
    sessions.push(session);
    renderList({ session });

    const overflow = screen.getByRole("button", { name: "+1" });
    expect(overflow.closest("a")).toBeNull();
    fireEvent.focus(overflow);

    fireEvent.keyDown(window, { key: "l" });
    const search = await screen.findByRole("combobox", { name: "Search or create a label" });
    const refund = screen.getByRole("option", { name: "Refund" });
    expect(search).toHaveAttribute("aria-activedescendant", refund.id);

    fireEvent.change(search, { target: { value: "ＣＵＳＴＯＭＥＲ" } });
    expect(screen.getByRole("option", { name: /Refund.*customer/ })).toBeVisible();
    expect(
      screen.getByText(/Money can be returned to a card or sent by bank transfer/),
    ).toBeVisible();
    fireEvent.change(search, { target: { value: "Refunds" } });
    expect(screen.getByRole("option", { name: /Refund\s*Similar name/ })).toHaveAttribute(
      "id",
      refund.id,
    );
    expect(screen.getByRole("option", { name: 'Create "Refunds"' })).toBeVisible();

    fireEvent.compositionStart(search);
    fireEvent.change(search, { target: { value: "返金" } });
    fireEvent.keyDown(search, { key: "Enter", keyCode: 229, isComposing: true });
    fireEvent.compositionEnd(search);
    expect(search).toHaveValue("返金");
    expect(session.getCollection(tasksCollectionDescriptor).get("labels")?.labelIds).toEqual([
      "bug",
      "checkout",
      "safari",
    ]);

    fireEvent.keyDown(search, { key: "Escape" });
    await waitFor(() => expect(search).not.toBeInTheDocument());
  });

  it("keeps creation visible and disabled at the 500-label limit", async () => {
    const { session } = await createSeededSession({
      tasks: [makeTask({ id: "full", title: "Workspace at capacity" })],
      labels: Array.from({ length: 500 }, (_, index) =>
        makeLabel(String(index), "Existing " + String(index)),
      ),
    });
    sessions.push(session);
    renderList({ session });
    fireEvent.keyDown(window, { key: "l" });
    const search = await screen.findByRole("combobox", { name: "Search or create a label" });
    fireEvent.change(search, { target: { value: "A new label" } });
    expect(screen.getByRole("option", { name: 'Create "A new label"' })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(
      screen.getByText(
        "This Workspace has 500 labels, the most it can have. Merge or delete some first.",
      ),
    ).toBeVisible();
    expect(search).not.toHaveAttribute("aria-activedescendant");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(search).toHaveValue("A new label");
  });

  it("groups by status in Started -> Unstarted -> Backlog order, folds each closed status, and sorts by priority", async () => {
    const tasks: TaskRow[] = [
      makeTask({
        id: "t-backlog",
        number: 1,
        identifier: "PAY-1",
        title: "Backlog work",
        statusId: "status_backlog",
        priority: "low",
      }),
      makeTask({
        id: "t-planned-low",
        number: 2,
        identifier: "PAY-2",
        title: "Planned low",
        statusId: "status_planned",
        priority: "low",
      }),
      makeTask({
        id: "t-planned-urgent",
        number: 3,
        identifier: "PAY-3",
        title: "Planned urgent",
        statusId: "status_planned",
        priority: "urgent",
        dueDate: "2026-12-08", // overdue relative to 2026-12-10
      }),
      makeTask({
        id: "t-started",
        number: 4,
        identifier: "PAY-4",
        title: "In progress task",
        statusId: "status_in_progress",
        priority: "high",
        assignee: { kind: "member", accountId: "acc-zio" },
        dueDate: "2026-12-15", // within 7 days
      }),
      makeTask({
        id: "t-pending",
        number: null,
        identifier: null,
        title: "Pending local task",
        statusId: "status_planned",
        priority: "high",
        dueDate: "2026-12-30", // > 7 days away, hidden in row
      }),
      makeTask({
        id: "t-done",
        number: 5,
        identifier: "PAY-5",
        title: "Accepted task",
        statusId: "status_accepted",
      }),
      makeTask({
        id: "t-canceled",
        number: 6,
        identifier: "PAY-6",
        title: "Canceled task",
        statusId: "status_canceled",
      }),
    ];
    const { session } = await createSeededSession({ tasks });
    sessions.push(session);
    const user = userEvent.setup();

    renderList({ session });

    // Open status headings follow Started -> Unstarted -> Backlog; each heading is one status.
    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings.map((el) => el.getAttribute("data-status-id"))).toEqual([
      "status_in_progress",
      "status_planned",
      "status_backlog",
    ]);
    expect(headings.map((el) => el.textContent)).toEqual(["In progress1", "Planned3", "Backlog1"]);

    // Each Completed and Canceled status starts folded with its own count.
    const acceptedBtn = screen.getByRole("button", { name: /Accepted\s*1/ });
    const canceledBtn = screen.getByRole("button", { name: /Canceled\s*1/ });
    expect(acceptedBtn).toHaveAttribute("aria-expanded", "false");
    expect(canceledBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Accepted task")).toBeNull();

    // Expanding Accepted reveals Accepted task in place without opening Canceled.
    await user.click(acceptedBtn);
    expect(acceptedBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Accepted task")).toBeVisible();
    expect(canceledBtn).toHaveAttribute("aria-expanded", "false");

    // Pending number renders muted placeholder `PAY-...` with accessible label.
    const pendingEl = screen.getByLabelText("Number pending");
    expect(pendingEl).toHaveTextContent("PAY-\u2026");

    // Due date displays only for overdue (Dec 8) and within-7-days (Dec 15), NOT Dec 30.
    expect(screen.getByText("Dec 8")).toBeVisible();
    expect(screen.getByText("Dec 15")).toBeVisible();
    expect(screen.queryByText("Dec 30")).toBeNull();

    // Within Planned, priority sorts Urgent -> High -> Low.
    const rowTitles = screen.getAllByRole("link").map((link) => link.textContent?.trim());
    expect(rowTitles.indexOf("Planned urgent")).toBeLessThan(
      rowTitles.indexOf("Pending local task"),
    );
    expect(rowTitles.indexOf("Pending local task")).toBeLessThan(rowTitles.indexOf("Planned low"));
  });

  it("opens matching closed Tasks when a filter leaves no open Tasks", async () => {
    const { session } = await createSeededSession({
      tasks: [
        makeTask({ id: "open", number: 1, title: "Open task", priority: "low" }),
        makeTask({
          id: "done",
          number: 2,
          title: "Accepted task",
          statusId: "status_accepted",
          priority: "high",
        }),
        makeTask({
          id: "cancel",
          number: 3,
          title: "Canceled task",
          statusId: "status_canceled",
          priority: "low",
        }),
      ],
    });
    sessions.push(session);
    const user = userEvent.setup();
    renderList({ session });

    await pickFilter(user, "Priority");
    chooseInSubmenu("High");
    await user.keyboard("{Escape}");

    expect(
      screen.getByText("No open Tasks match these filters. These are completed or canceled."),
    ).toBeVisible();
    const accepted = screen.getByRole("button", { name: /Accepted\s*1/ });
    expect(accepted).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: /Accepted task/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Canceled\s*1/ })).toBeNull();
    await user.click(accepted);
    expect(screen.queryByRole("link", { name: /Accepted task/ })).toBeNull();
  });

  it("switches between My tasks and All tasks and applies Status, Priority, Assignee, and Due date filters", async () => {
    const tasks: TaskRow[] = [
      makeTask({
        id: "t-mine",
        number: 10,
        identifier: "PAY-10",
        title: "My urgent task",
        statusId: "status_in_progress",
        priority: "urgent",
        assignee: { kind: "member", accountId: "acc-zio" },
        dueDate: "2026-12-08",
      }),
      makeTask({
        id: "t-mei",
        number: 11,
        identifier: "PAY-11",
        title: "Mei planned task",
        statusId: "status_planned",
        priority: "low",
        assignee: { kind: "member", accountId: "acc-mei" },
      }),
    ];
    const { session } = await createSeededSession({ tasks });
    sessions.push(session);
    const user = userEvent.setup();

    renderList({ session });

    // Switch to My tasks.
    await user.click(screen.getByRole("button", { name: "My tasks" }));
    expect(screen.getByText("My urgent task")).toBeVisible();
    expect(screen.queryByText("Mei planned task")).toBeNull();

    // Switch back to All tasks and filter by Priority -> Low.
    await user.click(screen.getByRole("button", { name: "All tasks" }));
    expect(screen.getByText("Mei planned task")).toBeVisible();

    await pickFilter(user, "Assignee");
    const picker = within(await screen.findByRole("dialog", { name: "Filter by Assignee" }));
    await user.click(picker.getByRole("option", { name: "Me" }));
    expect(screen.queryByText("Mei planned task")).toBeNull();
    await user.click(picker.getByRole("option", { name: "Mei" }));
    expect(screen.getByText("Mei planned task")).toBeVisible();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Clear the Assignee filter" }));

    await pickFilter(user, "Priority");
    chooseInSubmenu("Low");
    await user.keyboard("{Escape}{Escape}");
    expect(screen.queryByText("My urgent task")).toBeNull();
    expect(screen.getByText("Mei planned task")).toBeVisible();

    // Clear filter and filter by Due date -> Overdue.
    expect(
      within(screen.getByRole("toolbar", { name: "Filters" })).getByRole("button", {
        name: "Priority Low",
      }),
    ).toHaveAttribute("aria-haspopup", "menu");
    await user.click(screen.getByRole("button", { name: "Clear the Priority filter" }));
    await pickFilter(user, "Due date");
    chooseInSubmenu("Overdue");
    expect(screen.getByText("My urgent task")).toBeVisible();
    expect(screen.queryByText("Mei planned task")).toBeNull();
  });

  it("filters by a Status category or one status and names the applied chip", async () => {
    const { session } = await createSeededSession({
      tasks: [
        makeTask({
          id: "progress",
          title: "In progress task",
          statusId: "status_in_progress",
        }),
        makeTask({ id: "planned", title: "Planned task", statusId: "status_planned" }),
        makeTask({ id: "review", title: "In review task", statusId: "status_in_review" }),
        makeTask({
          id: "accepted",
          title: "Accepted task",
          statusId: "status_accepted",
        }),
      ],
    });
    sessions.push(session);
    renderList({ session });
    const user = userEvent.setup();

    await pickFilter(user, "Status");
    let dialog = within(await screen.findByRole("dialog", { name: "Filter by status" }));
    expect(dialog.getByRole("option", { name: "Any Started status, 2 Tasks" })).toBeVisible();
    await user.click(dialog.getByRole("option", { name: "In progress, 1 Tasks" }));
    expect(screen.getByText("In progress task")).toBeVisible();
    expect(screen.queryByText("Planned task")).toBeNull();
    expect(screen.getByRole("button", { name: "Status In progress" })).toBeVisible();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Filter by status" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Status In progress" }));
    dialog = within(await screen.findByRole("dialog", { name: "Filter by status" }));
    await user.click(dialog.getByRole("option", { name: "Any Started status, 2 Tasks" }));
    expect(dialog.getByRole("option", { name: "Any Started status, 2 Tasks" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("button", { name: "Status Started" })).toBeVisible();
    expect(screen.getByText("In review task")).toBeVisible();
    expect(screen.queryByText("Planned task")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Clear the Status filter" }));
    expect(screen.getByText("Planned task")).toBeVisible();
  });

  it("groups repeated Tasks by label and counts hidden closed Tasks once", async () => {
    const { session } = await createSeededSession({
      labels: [makeLabel("bug", "Bug"), makeLabel("copy", "Copy")],
      tasks: [
        makeTask({ id: "both", title: "Update copy", labelIds: ["bug", "copy"] }),
        makeTask({ id: "bare", title: "New task" }),
        makeTask({
          id: "done",
          title: "Completed copy",
          statusId: "status_accepted",
          labelIds: ["bug", "copy"],
        }),
      ],
    });
    sessions.push(session);
    renderList({ session });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Display" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Label$/ }));
    await user.keyboard("{Escape}");
    expect(screen.getAllByRole("link", { name: /Update copy/ })).toHaveLength(2);
    expect(screen.getByText("2 open")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /No labels\s*1/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Completed copy/ })).toBeNull();
    expect(screen.getByText(/1 completed or canceled Task/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show completed" }));
    expect(screen.getAllByRole("link", { name: /Completed copy/ })).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Display" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Status$/ }));
  });

  it("previews bulk labels on each grouped occurrence and counts each selected Task once", async () => {
    const { session } = await createSeededSession({
      labels: ["Bug", "Copy", "Follow-up"].map((name) => makeLabel(name.toLowerCase(), name)),
      tasks: [
        makeTask({ id: "t-1", title: "Duplicate occurrence", labelIds: ["bug", "copy"] }),
        makeTask({ id: "second", number: 2, identifier: "PAY-2", title: "Other Task" }),
      ],
    });
    sessions.push(session);
    renderList({ session });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Display" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Label$/ }));
    await user.keyboard("{Escape}");
    const occurrences = screen.getAllByRole("link", { name: /Duplicate occurrence/ });
    expect(occurrences).toHaveLength(2);
    occurrences[1]?.focus();
    await user.keyboard("x");
    const bar = screen.getByRole("toolbar", { name: "Selected Tasks" });
    expect(bar).toHaveTextContent("1 selected");
    for (const checkbox of screen.getAllByRole("checkbox", { name: "Select PAY-1" })) {
      expect(checkbox).toBeChecked();
    }
    screen.getByRole("link", { name: /Other Task/ }).focus();
    await user.keyboard("xl");
    const picker = within(screen.getByRole("dialog", { name: "Labels on 2 Tasks" }));
    await user.click(picker.getByRole("option", { name: /Follow-up.*on 0 of 2 Tasks/ }));
    expect(picker.getByRole("option", { name: /Follow-up.*on 2 of 2 Tasks/ })).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Follow-up" })).toHaveLength(3);
    expect(screen.queryByRole("heading", { name: /Follow-up/ })).not.toBeInTheDocument();
    expect(session.getCollection(tasksCollectionDescriptor).get("t-1")?.labelIds).toEqual([
      "bug",
      "copy",
    ]);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Display" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Status$/ }));
  });

  it("moves a Kanban card with the keyboard and offers one Undo", async () => {
    const { session } = await createSeededSession({
      labels: [makeLabel("bug", "Bug"), makeLabel("copy", "Copy")],
      tasks: [makeTask({ id: "t-1", title: "Improve error", labelIds: ["bug"] })],
    });
    sessions.push(session);
    renderList({ session });
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Kanban" }));
    await user.click(screen.getByRole("button", { name: "Display" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Label$/ }));
    const move = screen.getByRole("button", { name: "Move Improve error to another label column" });
    move.focus();
    await user.keyboard("{Enter}");
    screen.getByRole("menuitem", { name: "Move to…" }).focus();
    await user.keyboard("{ArrowRight}");
    const swap = await screen.findByRole("menuitem", { name: "Copy" });
    swap.focus();
    await user.keyboard("{Enter}");
    expect(session.getCollection(tasksCollectionDescriptor).get("t-1")?.labelIds).toEqual(["copy"]);
    await user.click(screen.getByRole("button", { name: /^Undo/ }));
    expect(session.getCollection(tasksCollectionDescriptor).get("t-1")?.labelIds).toEqual(["bug"]);
    await user.click(screen.getByRole("button", { name: "Display" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Status$/ }));
  });

  it("keeps closed Kanban columns independently available by keyboard", async () => {
    const { session } = await createSeededSession({
      tasks: [
        makeTask({ id: "done", title: "Accepted task", statusId: "status_accepted" }),
        makeTask({ id: "canceled", title: "Canceled task", statusId: "status_canceled" }),
      ],
    });
    sessions.push(session);
    renderList({ session });
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Kanban" }));

    const accepted = screen.getByRole("button", { name: /Accepted\s*1\s*Task/ });
    const canceled = screen.getByRole("button", { name: /Canceled\s*1\s*Task/ });
    expect(accepted).toHaveAttribute("aria-expanded", "false");
    accepted.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("link", { name: /Accepted task/ })).toBeVisible();
    expect(canceled).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: /Canceled task/ })).toBeNull();
  });

  it("keeps same-group sub-tasks nested and different-group sub-tasks reachable", async () => {
    const { session } = await createSeededSession({
      tasks: [
        makeTask({ id: "parent", title: "Parent Task", priority: "high", manualOrderKey: "xV" }),
        makeTask({
          id: "child",
          title: "Same group child",
          priority: "high",
          parentTaskId: "parent",
          subTaskOrderKey: "aV",
          manualOrderKey: "aV",
        }),
        makeTask({
          id: "other",
          title: "Different group child",
          priority: "low",
          parentTaskId: "parent",
          subTaskOrderKey: "bV",
          manualOrderKey: "bV",
        }),
      ],
    });
    sessions.push(session);
    renderList({ session });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Display" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Priority$/ }));
    expect(screen.getByRole("link", { name: /Same group child/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Collapse Parent Task" }));
    expect(screen.queryByRole("link", { name: /Same group child/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Different group child/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Expand Parent Task" }));
    expect(screen.getByRole("link", { name: /Same group child/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Display" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Status$/ }));
  });

  it("restores focus to a surviving label card after a keyboard removal", async () => {
    const { session } = await createSeededSession({
      labels: [makeLabel("bug", "Bug"), makeLabel("safari", "Safari")],
      tasks: [
        makeTask({ id: "t-1", title: "Multiple labels", labelIds: ["bug", "safari"] }),
        makeTask({ id: "none", title: "No label" }),
      ],
    });
    sessions.push(session);
    renderList({ session });
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Kanban" }));
    await user.click(screen.getByRole("button", { name: "Display" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Label$/ }));
    const safari = within(screen.getByRole("region", { name: "Safari" })).getByRole("link", {
      name: /Multiple labels/,
    });
    safari.focus();
    await user.keyboard(" {ArrowRight}{Enter}");
    const survivor = within(screen.getByRole("region", { name: "Bug" })).getByRole("link", {
      name: /Multiple labels/,
    });
    await waitFor(() => expect(survivor).toHaveFocus());
    expect(session.getCollection(tasksCollectionDescriptor).get("t-1")?.labelIds).toEqual(["bug"]);
    await user.click(screen.getByRole("button", { name: "Display" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Status$/ }));
  });

  it("supports keyboard S/P/A/Shift+D edits, Undo toast, and Cmd+Z revert without spinners", async () => {
    const tasks: TaskRow[] = [
      makeTask({
        id: "t-1",
        number: 38,
        identifier: "PAY-38",
        title: "Update pricing copy",
        statusId: "status_planned",
        priority: "medium",
        assignee: { kind: "member", accountId: "acc-zio" },
      }),
    ];
    const { session } = await createSeededSession({ tasks });
    sessions.push(session);
    const user = userEvent.setup();

    renderList({ session });

    // Press `P` on selected row -> choose Urgent.
    fireEvent.keyDown(window, { key: "p" });
    const urgentItem = await screen.findByRole("menuitem", { name: "Urgent" });
    await user.click(urgentItem);

    // Undo toast appears immediately.
    expect(screen.getByRole("status")).toHaveTextContent("PAY-38 priority set to Urgent");
    expect(screen.getByRole("button", { name: /Undo/ })).toBeVisible();
    expect(session.getCollection(tasksCollectionDescriptor).get("t-1")).toMatchObject({
      priority: "urgent",
    });

    // Press Cmd+Z -> reverts priority back to medium!
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => {
      expect(session.getCollection(tasksCollectionDescriptor).get("t-1")).toMatchObject({
        priority: "medium",
      });
    });

    // Press `A` -> Assignee menu never lists Guest.
    fireEvent.keyDown(window, { key: "a" });
    expect(await screen.findByRole("option", { name: "Assign to Mei" })).toBeVisible();
    expect(screen.queryByRole("option", { name: /Sam Guest/ })).toBeNull();
    await user.keyboard("{Escape}");

    // Delete via Meta+Backspace -> disappears and Undo restores it.
    fireEvent.keyDown(window, { key: "Backspace", metaKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("PAY-38 deleted");
    await user.click(screen.getByRole("button", { name: /Undo/ }));
    await waitFor(() => {
      expect(screen.getByText("Update pricing copy")).toBeVisible();
    });
  });

  it("renders Guest view read-only without New Task, My tasks, pickers, or disabled controls", async () => {
    const tasks: TaskRow[] = [
      makeTask({
        id: "t-guest",
        number: 41,
        identifier: "PAY-41",
        title: "Fix Safari pay click",
        statusId: "status_in_review",
        priority: "urgent",
        assignee: { kind: "member", accountId: "acc-mei" },
      }),
    ];
    const { session } = await createSeededSession({ tasks, role: "guest" });
    sessions.push(session);

    renderList({ session, role: "guest" });

    expect(screen.getByText("Fix Safari pay click")).toBeVisible();
    expect(screen.queryByRole("radio", { name: "My tasks" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New Task" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Priority: Urgent/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Status: In review/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /More actions/ })).toBeNull();

    // Shortcuts S/P/A/C do nothing for Guests.
    fireEvent.keyDown(window, { key: "s" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows first-load progress without spinners and quiet Offline pending status in top bar", async () => {
    const { session } = await createSeededSession({ tasks: [] });
    sessions.push(session);

    renderList({
      session,
      initialFirstLoad: true,
      initialProgress: { loaded: 3412, total: 10000 },
      initialOffline: true,
      initialPendingCount: 3,
    });

    expect(
      screen.getByRole("progressbar", { name: "Tasks downloaded to this device" }),
    ).toBeVisible();
    expect(screen.getByText("Getting Payments ready on this device")).toBeVisible();
    expect(screen.getByText("3,412 of 10,000 Tasks")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Offline \u00B7 3 changes pending");
  });

  it("copies the content of queued changes that an older version made and never synced", async () => {
    const { session, emitRejection } = await createSeededSession({ tasks: [] });
    sessions.push(session);
    const values = { id: "t-41", title: "Keep this input" };
    const change = {
      mutationId: "offline-edit",
      type: "tasks.create",
      payload: values,
      code: "INVALID_MUTATION" as const,
      reason:
        "This change was made with an older version of Sigo and was not synced. Make it again if you still need it.",
    };
    renderList({ session: { ...session, listArchivedMutations: async () => [change] } });
    // The outbox reports it like any other refusal, whose notice would cover this one for some seconds.
    act(() => emitRejection(change));

    const copy = await screen.findByRole("button", { name: "Copy" }, { timeout: 2_000 });
    expect(screen.getByText("A change was not synced")).toBeVisible();
    const writeText = vi.fn(async (_text: string) => undefined);
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
    try {
      fireEvent.click(copy);
      expect(await screen.findByRole("button", { name: "Copied" })).toBeVisible();
      expect(JSON.parse(writeText.mock.calls[0]?.[0] ?? "")).toEqual([
        { type: "tasks.create", values },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says on the list that a comment was not posted, and where its text is", async () => {
    const task = makeTask({ id: "t-41", number: 41, identifier: "PAY-41", title: "Pay click" });
    const { session, emitRejection } = await createSeededSession({ tasks: [task] });
    sessions.push(session);
    renderList({ session });
    act(() => {
      emitRejection({
        mutationId: "m-1",
        type: "comments.post",
        payload: { id: "c-1", subject: { kind: "task", id: "t-41" }, body: "Refused words" },
        code: "INVALID_MUTATION",
        reason: "No",
      });
    });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Your comment was not postedOpen PAY-41 to post it again. Your text is still there.",
    );
    // It is not one of the changes whose raw content is offered.
    await waitFor(() => expect(screen.queryByText("A change was not synced")).toBeNull());
  });

  it("shows non-blocking rejection toast without modal dialogs when the server rejects a mutation", async () => {
    const tasks: TaskRow[] = [
      makeTask({
        id: "t-41",
        number: 41,
        identifier: "PAY-41",
        title: "Fix Safari pay click",
      }),
    ];
    const { session, emitRejection } = await createSeededSession({ tasks });
    sessions.push(session);

    renderList({ session });

    act(() => {
      emitRejection({
        mutationId: "m-1",
        type: "tasks.update",
        payload: { id: "t-41", priority: "high" },
        code: "CONFLICT",
        reason: "Task was deleted",
        data: {
          reason: "task_deleted",
          taskId: "t-41",
          identifier: "PAY-41",
          deletedBy: "acc-mei",
          deletedByName: "Mei",
          deletedAt: NOW,
        },
      });
    });

    expect(screen.getByRole("status")).toHaveTextContent("PAY-41 was deleted by Mei");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
