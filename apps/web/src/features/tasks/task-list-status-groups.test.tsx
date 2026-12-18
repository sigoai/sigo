import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import { DEFAULT_TASK_STATUSES } from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import {
  createSeededSession,
  makeStatus,
  makeTask,
  renderList,
} from "./task-list-test-fixture.tsx";

function dragEvent(type: string): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const store = new Map<string, string>();
  Object.defineProperty(event, "dataTransfer", {
    value: {
      effectAllowed: "",
      dropEffect: "",
      setData: (key: string, value: string) => {
        store.set(key, value);
      },
      getData: (key: string) => store.get(key) ?? "",
    },
  });
  return event;
}

function dragElementTo(source: Element, target: Element) {
  fireEvent(source, dragEvent("dragstart"));
  fireEvent(target, dragEvent("dragover"));
  fireEvent(target, dragEvent("drop"));
}

const PAYMENTS_STATUSES = [
  ...DEFAULT_TASK_STATUSES,
  makeStatus({ id: "status_next_up", name: "Next up", category: "unstarted", position: 1 }),
  makeStatus({
    id: "status_staging",
    name: "Staging",
    category: "started",
    position: 3,
    color: "label-violet",
  }),
  makeStatus({ id: "status_shipped", name: "Shipped", category: "completed", position: 1 }),
  makeStatus({ id: "status_rejected", name: "Rejected", category: "canceled", position: 2 }),
];

describe("TaskListView status groups", () => {
  const sessions: WorkspaceSyncSession[] = [];

  afterEach(() => {
    cleanup();
    for (const session of sessions) session.close();
    sessions.length = 0;
  });

  it("groups custom statuses in list order with each closed status folded on its own", async () => {
    const { session } = await createSeededSession({
      statuses: PAYMENTS_STATUSES,
      tasks: [
        makeTask({ id: "progress", title: "Progress task", statusId: "status_in_progress" }),
        makeTask({ id: "next", title: "Next task", statusId: "status_next_up" }),
        makeTask({ id: "planned", title: "Planned task", statusId: "status_planned" }),
        makeTask({ id: "staging", title: "Staging task", statusId: "status_staging" }),
        makeTask({ id: "backlog", title: "Backlog task", statusId: "status_backlog" }),
        makeTask({ id: "accepted", title: "Accepted task", statusId: "status_accepted" }),
        makeTask({ id: "shipped", title: "Shipped task", statusId: "status_shipped" }),
        makeTask({ id: "rejected", title: "Rejected task", statusId: "status_rejected" }),
      ],
    });
    sessions.push(session);
    const user = userEvent.setup();
    renderList({ session });

    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings.map((el) => el.getAttribute("data-status-id"))).toEqual([
      "status_staging",
      "status_in_progress",
      "status_next_up",
      "status_planned",
      "status_backlog",
    ]);
    expect(headings.map((el) => el.textContent)).toEqual([
      "Staging1",
      "In progress1",
      "Next up1",
      "Planned1",
      "Backlog1",
    ]);

    const folded = screen.getAllByRole("button", { expanded: false });
    expect(
      folded
        .filter((button) => button.hasAttribute("data-status-id"))
        .map((button) => button.getAttribute("data-status-id")),
    ).toEqual(["status_accepted", "status_shipped", "status_rejected"]);
    expect(screen.queryByText("Shipped task")).toBeNull();
    expect(screen.queryByText("Rejected task")).toBeNull();

    const shipped = screen.getByRole("button", { name: /Shipped\s*1/ });
    await user.click(shipped);
    expect(shipped).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Shipped task")).toBeVisible();
    expect(screen.queryByText("Rejected task")).toBeNull();
    expect(screen.getByRole("button", { name: /Accepted\s*1/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await user.click(screen.getByRole("button", { name: /Rejected\s*1/ }));
    expect(screen.getByText("Rejected task")).toBeVisible();
  });

  it("nests sub-tasks only inside the parent's status group and shows the parent title otherwise", async () => {
    const { session } = await createSeededSession({
      statuses: PAYMENTS_STATUSES,
      tasks: [
        makeTask({ id: "parent", title: "Parent in staging", statusId: "status_staging" }),
        makeTask({
          id: "same",
          title: "Child in staging",
          parentTaskId: "parent",
          sortKey: "a0",
          statusId: "status_staging",
        }),
        makeTask({
          id: "other",
          title: "Child in progress",
          parentTaskId: "parent",
          sortKey: "a1",
          statusId: "status_in_progress",
        }),
      ],
    });
    sessions.push(session);
    renderList({ session });

    const rowFor = (title: string) =>
      screen
        .getAllByRole("link")
        .find((link) => link.textContent?.includes(title))
        ?.closest<HTMLElement>('[data-slot="task-row"]');
    const sameRow = rowFor("Child in staging");
    const otherRow = rowFor("Child in progress");
    if (!sameRow || !otherRow) throw new Error("Expected both sub-task rows");
    expect(sameRow).toHaveAttribute("data-depth", "1");
    expect(sameRow.textContent).not.toContain("Parent in staging");
    expect(otherRow).toHaveAttribute("data-depth", "0");
    expect(within(otherRow).getByText("Parent in staging")).toBeVisible();
  });

  it("shows one Kanban column per live status, keeps open columns fixed width, and drags cards to change status with Undo", async () => {
    const { session } = await createSeededSession({
      statuses: PAYMENTS_STATUSES,
      tasks: [
        makeTask({ id: "planned", title: "Planned card", statusId: "status_planned" }),
        makeTask({ id: "accepted", title: "Accepted card", statusId: "status_accepted" }),
      ],
    });
    sessions.push(session);
    const user = userEvent.setup();
    renderList({ session });
    await user.click(screen.getByRole("radio", { name: "Kanban" }));

    const board = screen.getByRole("region", { name: "Task Kanban" });
    const headings = within(board).getAllByRole("heading");
    expect(headings.map((heading) => heading.textContent)).toEqual([
      "Backlog0",
      "Planned1",
      "Next up0",
      "In progress0",
      "In review0",
      "Changes requested0",
      "Staging0",
    ]);
    const stagingColumn = within(board).getByRole("region", { name: "Staging" });
    expect(stagingColumn).toHaveClass("w-[13.333333rem]");
    const plannedColumn = within(board).getByRole("region", { name: "Planned" });
    const card = within(plannedColumn).getByRole("article");
    dragElementTo(card, stagingColumn);
    expect(session.getCollection(tasksCollectionDescriptor).get("planned")?.statusId).toBe(
      "status_staging",
    );
    expect(within(stagingColumn).getByText("Planned card")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("PAY-1 moved to Staging");
    await user.click(screen.getByRole("button", { name: /^Undo/ }));
    expect(session.getCollection(tasksCollectionDescriptor).get("planned")?.statusId).toBe(
      "status_planned",
    );
    expect(within(plannedColumn).getByText("Planned card")).toBeVisible();

    // Narrow closed columns stay pinned at the right edge and accept a dropped card.
    const closedColumns = within(board).getByRole("group", { name: "Closed columns" });
    const acceptedButton = within(closedColumns).getByRole("button", {
      name: /Accepted\s*1\s*Task/,
    });
    expect(acceptedButton).toHaveAttribute("aria-expanded", "false");
    dragElementTo(within(plannedColumn).getByRole("article"), acceptedButton);
    expect(session.getCollection(tasksCollectionDescriptor).get("planned")?.statusId).toBe(
      "status_accepted",
    );
    const acceptedButtonWithCard = within(closedColumns).getByRole("button", {
      name: /Accepted\s*2\s*Tasks/,
    });
    expect(acceptedButtonWithCard).toBeVisible();
    await user.click(acceptedButtonWithCard);
    const acceptedColumn = within(board).getByRole("region", { name: "Accepted" });
    expect(acceptedColumn).toHaveClass("w-[13.333333rem]");
    expect(within(acceptedColumn).getByText("Accepted card")).toBeVisible();
    expect(within(acceptedColumn).getByText("Planned card")).toBeVisible();
  });
});
