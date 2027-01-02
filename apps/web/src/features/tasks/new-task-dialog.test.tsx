import { DEFAULT_TASK_STATUSES, type TaskStatusRow } from "@sigo/tasks/contract";
import {
  createProjectInputSchema,
  createWorkspaceProject,
  type Workspace,
  type WorkspaceMember,
} from "@sigo/workspaces/contract";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NewTaskDialog } from "./new-task-dialog.tsx";
import { clearNewTaskDraft, readNewTaskDraft } from "./task-draft-storage.ts";

const WORKSPACE: Workspace = {
  id: "ws-pay",
  name: "Payments",
  key: "PAY",
  address: "pay",
  formerAddresses: [],
  color: "tile-1",
  role: "owner",
  memberCount: 3,
  membersCanInvite: true,
  canInvite: true,
  version: 1,
  createdAt: 1000,
  updatedAt: 1000,
};

function replaceNewTaskStatus(status: TaskStatusRow): TaskStatusRow {
  if (!status.roles.includes("new_task")) return status;
  return {
    ...status,
    id: "status_todo",
    name: "Todo",
    nameKey: "todo",
    color: "label-teal",
  };
}

const MEMBERS: readonly WorkspaceMember[] = [
  {
    accountId: "acc-zio",
    name: "Zio",
    role: "owner",
    joinedAt: 1000,
    via: "created",
    you: true,
  },
  {
    accountId: "acc-mei",
    name: "Mei",
    role: "member",
    joinedAt: 1001,
    via: "invitation",
    you: false,
  },
  {
    accountId: "acc-sam",
    name: "Sam Guest",
    role: "guest",
    joinedAt: 1002,
    via: "link",
    you: false,
  },
];

describe("NewTaskDialog", () => {
  const origin = "https://api.sigo.sh";

  afterEach(() => {
    cleanup();
    clearNewTaskDraft(origin, WORKSPACE.id);
    localStorage.clear();
  });

  it("focuses the title input, submits via Cmd+Enter, and clears the draft", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    const onOpenChange = vi.fn();

    render(
      <NewTaskDialog
        open
        onOpenChange={onOpenChange}
        workspace={WORKSPACE}
        serviceOrigin={origin}
        statuses={DEFAULT_TASK_STATUSES}
        members={MEMBERS}
        onCreate={onCreate}
      />,
    );

    const title = screen.getByRole("textbox", { name: "Title" });
    await waitFor(() => expect(title).toHaveFocus());
    expect(screen.getByRole("button", { name: /Create Task/ })).toBeDisabled();

    await user.type(title, "Fix Safari pay click");
    expect(screen.getByRole("button", { name: /Create Task/ })).toBeEnabled();

    fireEvent.keyDown(title, { key: "Enter", metaKey: true });

    expect(onCreate).toHaveBeenCalledWith({
      title: "Fix Safari pay click",
      description: "",
      statusId: "status_planned",
      priority: "none",
      assignee: null,
      dueDate: null,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(readNewTaskDraft(origin, WORKSPACE.id)).toBeNull();
  });

  it("prefills a Project and submits the changed association", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    const makeProject = (id: string, name: string) =>
      createWorkspaceProject(createProjectInputSchema.parse({ id, name }), "acc-zio", 1000);
    const payments = makeProject("660a1cdc-c11b-4c1f-98ac-ba8c680e45f9", "Payments v2");
    const checkout = makeProject("770a1cdc-c11b-4c1f-98ac-ba8c680e45f9", "Checkout");

    render(
      <NewTaskDialog
        open
        onOpenChange={vi.fn()}
        workspace={WORKSPACE}
        serviceOrigin={origin}
        statuses={DEFAULT_TASK_STATUSES}
        members={MEMBERS}
        projects={[payments, checkout]}
        initialProjectId={payments.id}
        onCreate={onCreate}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Project: Payments v2" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Checkout" }));
    await user.type(screen.getByRole("textbox", { name: "Title" }), "Add ledger support");
    await user.click(screen.getByRole("button", { name: /Create Task/ }));
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ projectId: checkout.id }));
  });

  it("supports Create more without closing the dialog and announces each created Task", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    const onOpenChange = vi.fn();

    render(
      <NewTaskDialog
        open
        onOpenChange={onOpenChange}
        workspace={WORKSPACE}
        serviceOrigin={origin}
        statuses={DEFAULT_TASK_STATUSES}
        members={MEMBERS}
        onCreate={onCreate}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Create more" }));
    const title = screen.getByRole("textbox", { name: "Title" });
    await user.type(title, "First rapid task");
    await user.click(screen.getByRole("button", { name: /Create Task/ }));

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(title).toHaveValue("");
    expect(screen.getByRole("status")).toHaveTextContent("Created First rapid task");

    await user.type(title, "Second rapid task");
    fireEvent.keyDown(title, { key: "Enter", metaKey: true });
    expect(onCreate).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("status")).toHaveTextContent("Created Second rapid task");
  });

  it("restores an unsent draft on reopen and clears it on Discard", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();

    const { rerender } = render(
      <NewTaskDialog
        open
        onOpenChange={vi.fn()}
        workspace={WORKSPACE}
        serviceOrigin={origin}
        statuses={DEFAULT_TASK_STATUSES}
        members={MEMBERS}
        onCreate={onCreate}
      />,
    );

    await user.type(screen.getByRole("textbox", { name: "Title" }), "Saved draft title");
    const descEditor = screen.getByRole("textbox", { name: "Description" });
    fireEvent.paste(descEditor, {
      clipboardData: {
        files: [],
        items: [],
        getData: (type: string) => (type === "text/plain" ? "Verify checkout on Safari" : ""),
      },
    });

    await waitFor(() => {
      expect(readNewTaskDraft(origin, WORKSPACE.id)?.description).toContain(
        "Verify checkout on Safari",
      );
    });

    // Close and reopen dialog.
    rerender(
      <NewTaskDialog
        open={false}
        onOpenChange={vi.fn()}
        workspace={WORKSPACE}
        serviceOrigin={origin}
        statuses={DEFAULT_TASK_STATUSES}
        members={MEMBERS}
        onCreate={onCreate}
      />,
    );
    rerender(
      <NewTaskDialog
        open
        onOpenChange={vi.fn()}
        workspace={WORKSPACE}
        serviceOrigin={origin}
        statuses={DEFAULT_TASK_STATUSES}
        members={MEMBERS}
        onCreate={onCreate}
      />,
    );

    expect(screen.getByText("Draft restored")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Saved draft title");
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "Description" })).toHaveTextContent(
        "Verify checkout on Safari",
      );
    });

    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByText("Draft restored")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("");
    expect(readNewTaskDraft(origin, WORKSPACE.id)).toBeNull();
  });

  it("assigns a new Task through the keyboard and excludes Guests from the picker", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();

    render(
      <NewTaskDialog
        open
        onOpenChange={vi.fn()}
        workspace={WORKSPACE}
        serviceOrigin={origin}
        statuses={DEFAULT_TASK_STATUSES}
        members={MEMBERS}
        onCreate={onCreate}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Assignee: Unassigned" }));
    const search = screen.getByRole("combobox", { name: "Assign to…" });
    expect(search).toHaveFocus();
    expect(screen.getByRole("option", { name: "Assign to me" })).toBeVisible();
    expect(screen.getByRole("option", { name: "Assign to Mei" })).toBeVisible();
    expect(screen.queryByRole("option", { name: /Sam Guest/ })).toBeNull();
    expect(screen.queryByRole("option", { name: "Unassign" })).toBeNull();
    await user.type(search, "Sam");
    expect(screen.getByRole("status")).toHaveTextContent("Guests cannot be assigned.");
    await user.clear(search);
    await user.keyboard("{ArrowDown}{Enter}");
    await user.click(screen.getByRole("button", { name: "Assignee: Mei" }));
    expect(screen.getByRole("option", { name: "Unassign" })).toBeVisible();
    await user.keyboard("{Escape}");
    await user.type(screen.getByRole("textbox", { name: "Title" }), "Assigned task");
    await user.click(screen.getByRole("button", { name: /Create Task/ }));

    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Assigned task",
        assignee: { kind: "member", accountId: "acc-mei" },
      }),
    );
  });
  it("uses the status holding the new_task role even after its id and name change", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    const statuses: readonly TaskStatusRow[] = DEFAULT_TASK_STATUSES.map(replaceNewTaskStatus);

    render(
      <NewTaskDialog
        open
        onOpenChange={vi.fn()}
        workspace={WORKSPACE}
        serviceOrigin={origin}
        statuses={statuses}
        members={MEMBERS}
        onCreate={onCreate}
      />,
    );

    expect(screen.getByRole("button", { name: "Status: Todo" })).toBeVisible();
    await user.type(screen.getByRole("textbox", { name: "Title" }), "Role-driven task");
    await user.click(screen.getByRole("button", { name: /Create Task/ }));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Role-driven task", statusId: "status_todo" }),
    );
  });
});
