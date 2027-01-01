import { createWorkspaceDocumentListItem } from "@sigo/documents/contract";
import { DEFAULT_TASK_STATUSES, type TaskRow, type TaskStatusRow } from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MENTION_PICKER_GROUPS,
  DocumentMentionMenu,
  buildMentionPickerItems,
} from "./document-mention-menu.tsx";

const NOW = 1_765_700_000_000;

const sampleMembers: readonly WorkspaceMember[] = [
  {
    accountId: "acc-mei",
    name: "Mei",
    email: "mei@example.com",
    role: "member",
    via: "invitation",
    joinedAt: NOW,
    you: false,
  },
  {
    accountId: "acc-leen",
    name: "Leen",
    email: "leen@example.com",
    role: "owner",
    via: "created",
    joinedAt: NOW,
    you: true,
  },
];

const sampleTasks: readonly TaskRow[] = [
  {
    id: "task-41",
    identifier: "PAY-41",
    number: 41,
    title: "Safari pay button",
    statusId: "status_in_progress",
    priority: "high",
    assignee: { kind: "member", accountId: "acc-mei" },
    dueDate: null,
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId: "proj-1",
    outcomeId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey: "aV",
    labelIds: [],
    createdBy: "acc-leen",
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    deletedBy: null,
  },
];

const parentDoc = createWorkspaceDocumentListItem(
  { id: "01941234-5678-7abc-8def-000000000001", title: "Payments" },
  NOW,
);
const currentDoc = createWorkspaceDocumentListItem(
  {
    id: "01941234-5678-7abc-8def-000000000002",
    title: "Checkout runbook",
    parentId: parentDoc.id,
  },
  NOW,
);
const incidentDoc = createWorkspaceDocumentListItem(
  {
    id: "01941234-5678-7abc-8def-000000000003",
    title: "Incident log",
    parentId: parentDoc.id,
  },
  NOW,
);
const deletedDoc = {
  ...createWorkspaceDocumentListItem(
    { id: "01941234-5678-7abc-8def-000000000004", title: "Old draft" },
    NOW,
  ),
  deletedAt: NOW,
};

const sampleProjects: readonly WorkspaceProject[] = [
  {
    id: "proj-1",
    shortId: "abcdef012345",
    name: "Safari checkout",
    summary: "Safari checkout rollout",
    icon: null,
    color: "tile-1",
    briefMarkdown: "",
    status: "in_progress",
    leadAccountId: "acc-leen",
    targetDate: null,
    repositories: [],
    createdBy: "acc-leen",
    createdAt: NOW,
    updatedAt: NOW,
    startedAt: NOW,
    closedAt: null,
    deletedAt: null,
    deletedBy: null,
    deletedByName: null,
  },
  {
    id: "proj-deleted",
    shortId: "abcdef012346",
    name: "Archived launch",
    summary: "Deleted project",
    icon: null,
    color: "tile-2",
    briefMarkdown: "",
    status: "planned",
    leadAccountId: null,
    targetDate: null,
    repositories: [],
    createdBy: "acc-leen",
    createdAt: NOW,
    updatedAt: NOW,
    startedAt: null,
    closedAt: null,
    deletedAt: NOW,
    deletedBy: "acc-leen",
    deletedByName: "Leen",
  },
];

describe("DocumentMentionMenu (SIGO-799, DeskWorkspaceDocuments mention)", () => {
  afterEach(() => {
    cleanup();
  });

  it("groups People, Tasks, Documents, and Projects with secondary metadata and excludes deleted/current items", () => {
    expect(MENTION_PICKER_GROUPS).toEqual([
      "People",
      "Explainers",
      "Tasks",
      "Documents",
      "Projects",
    ]);
    const items = buildMentionPickerItems({
      query: "",
      members: sampleMembers,
      tasks: sampleTasks,
      statuses: DEFAULT_TASK_STATUSES,
      documents: [parentDoc, currentDoc, incidentDoc, deletedDoc],
      projects: sampleProjects,
      currentDocumentId: currentDoc.id,
    });

    expect(items.map((item) => [item.group, item.label, item.meta])).toEqual([
      ["People", "Mei", "Member"],
      ["People", "Leen", "Owner"],
      ["Tasks", "PAY-41 Safari pay button", "In progress"],
      ["Documents", "Payments", ""],
      ["Documents", "Incident log", "Payments"],
      ["Projects", "Safari checkout", "In progress"],
    ]);
  });

  it("filters live across names, keys, parent titles, and statuses", () => {
    const filtered = buildMentionPickerItems({
      query: "safari",
      members: sampleMembers,
      tasks: sampleTasks,
      statuses: DEFAULT_TASK_STATUSES,
      documents: [parentDoc, currentDoc, incidentDoc],
      projects: sampleProjects,
      currentDocumentId: currentDoc.id,
    });
    expect(filtered.map((item) => item.kind)).toEqual(["task", "project"]);
  });

  it("shows the authorized Explainer title in the picker and adds only its identity to editor content", () => {
    const id = "01941234-5678-7abc-8def-0123456789ab";
    const items = buildMentionPickerItems({
      query: "terminal",
      members: sampleMembers,
      tasks: sampleTasks,
      statuses: DEFAULT_TASK_STATUSES,
      documents: [parentDoc],
      projects: sampleProjects,
      explainers: [
        {
          id,
          entryId: null,
          title: "Terminal design",
          authorName: "Mei",
          version: 1,
          canShare: true,
          audience: "Only you",
        },
      ],
    });
    expect(items).toMatchObject([
      {
        kind: "explainer",
        group: "Explainers",
        targetId: id,
        label: "Terminal design",
        insertLabel: "",
        meta: "Only you",
      },
    ]);
  });

  it("resolves a merged Task status to the live status and renders its own color", () => {
    const doing: TaskStatusRow = {
      ...DEFAULT_TASK_STATUSES[2]!,
      id: "status_doing",
      name: "Doing",
      nameKey: "doing",
      color: "label-teal",
      roles: ["work_started"],
    };
    const statuses: readonly TaskStatusRow[] = [
      ...DEFAULT_TASK_STATUSES.filter((status) => !status.roles.includes("work_started")),
      doing,
      {
        ...doing,
        id: "status_old_doing",
        name: "Old doing",
        nameKey: "old doing",
        color: "label-red",
        roles: [],
        mergedIntoId: "status_doing",
        deletedAt: NOW,
      },
    ];
    const items = buildMentionPickerItems({
      query: "",
      members: [],
      tasks: [{ ...sampleTasks[0]!, statusId: "status_old_doing" }],
      statuses,
      documents: [],
      projects: [],
    });
    expect(items).toMatchObject([
      {
        kind: "task",
        meta: "Doing",
        taskStatus: { id: "status_doing", name: "Doing", color: "label-teal" },
      },
    ]);
    const { container } = render(
      <DocumentMentionMenu
        items={items}
        statuses={statuses}
        selectedIndex={0}
        onSelectIndex={vi.fn()}
        onSelectItem={vi.fn()}
      />,
    );
    const glyph = container.querySelector('[data-slot="task-status-glyph"]');
    expect(glyph).toHaveAttribute("data-category", "started");
    expect(glyph).toHaveStyle({ color: "var(--label-teal)" });
    expect(screen.getByRole("option", { name: /PAY-41 Safari pay button/ })).toHaveTextContent(
      "Doing",
    );
  });

  it("renders accessible listbox options and invokes hover/selection callbacks", () => {
    const items = buildMentionPickerItems({
      query: "",
      members: sampleMembers,
      tasks: sampleTasks,
      statuses: DEFAULT_TASK_STATUSES,
      documents: [parentDoc, currentDoc, incidentDoc],
      projects: sampleProjects,
      currentDocumentId: currentDoc.id,
    });
    const onSelectIndex = vi.fn();
    const onSelectItem = vi.fn();

    render(
      <DocumentMentionMenu
        items={items}
        selectedIndex={0}
        onSelectIndex={onSelectIndex}
        onSelectItem={onSelectItem}
      />,
    );

    const listbox = screen.getByRole("listbox", { name: "Mention" });
    expect(listbox).toBeVisible();
    expect(screen.getByRole("group", { name: "People" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Tasks" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Documents" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Projects" })).toBeVisible();

    const taskOption = screen.getByRole("option", { name: /PAY-41 Safari pay button/ });
    fireEvent.mouseEnter(taskOption);
    expect(onSelectIndex).toHaveBeenCalledWith(2);

    fireEvent.mouseDown(taskOption);
    expect(onSelectItem).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "task", targetId: "task-41" }),
    );
  });
});
