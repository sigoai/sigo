import { createTestQueryClient } from "@sigo/state/testing";
import { TASK_SYNC_COLLECTIONS, tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
  TASKS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  formatOwnerClearedNote,
  type DeletedTaskInfo,
  type TaskEvent,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { Workspace, WorkspaceMember, WorkspaceRole } from "@sigo/workspaces/contract";
import { openWorkspaceSyncSession, type WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TaskDeletedView } from "./task-deleted-view.tsx";
import { buildTaskShareUrl } from "./task-detail-helpers.ts";
import { TaskDetailView, type TaskDetailViewProps } from "./task-detail-view.tsx";
import { WorkspaceTasksSyncProvider } from "./workspace-tasks-sync-context.tsx";

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

const WORKSPACE: Workspace = {
  id: "ws-pay",
  name: "Payments",
  key: "PAY",
  color: "tile-1",
  role: "owner",
  memberCount: 3,
  membersCanInvite: true,
  canInvite: true,
  version: 1,
  createdAt: NOW - 10 * 86_400_000,
  updatedAt: NOW - 86_400_000,
};

const MEMBERS: readonly WorkspaceMember[] = [
  {
    accountId: "acc-zio",
    name: "Zio",
    role: "owner",
    joinedAt: NOW - 10 * 86_400_000,
    via: "created",
    you: true,
  },
  {
    accountId: "acc-mei",
    name: "Mei",
    role: "member",
    joinedAt: NOW - 5 * 86_400_000,
    via: "invitation",
    you: false,
  },
  {
    accountId: "acc-sam",
    name: "Sam Guest",
    role: "guest",
    joinedAt: NOW - 3 * 86_400_000,
    via: "link",
    you: false,
  },
];

function makeTask(
  overrides: Partial<TaskRow> & { readonly id: string; readonly title: string },
): TaskRow {
  return {
    number: 41,
    identifier: "PAY-41",
    statusId: "status_planned",
    priority: "high",
    ownerId: "acc-mei",
    dueDate: "2026-12-12",
    descriptionMarkdown:
      "The pay button does not respond in **Safari 17**.\n\n- [x] Reproduce in Safari 17\n- [ ] VoiceOver reads the button label",
    descriptionSource: "markdown",
    projectId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey: "aV",
    labelIds: [],
    createdBy: "acc-mei",
    createdAt: Date.UTC(2026, 11, 4, 10, 0, 0),
    updatedAt: NOW - 9 * 60_000,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

function roleReplacedStatuses(): readonly TaskStatusRow[] {
  const statuses: TaskStatusRow[] = DEFAULT_TASK_STATUSES.map((status) => {
    if (status.roles.includes("new_task")) {
      return { ...status, id: "status_todo", name: "Todo", nameKey: "todo", color: "label-teal" };
    }
    if (status.roles.includes("work_started")) {
      return {
        ...status,
        id: "status_doing",
        name: "Doing",
        nameKey: "doing",
        color: "label-violet",
      };
    }
    if (status.roles.includes("accepted")) {
      return { ...status, id: "status_shipped", name: "Done", nameKey: "done" };
    }
    if (status.roles.includes("canceled")) {
      return {
        ...status,
        id: "status_stopped",
        name: "Stopped",
        nameKey: "stopped",
        color: "label-red",
      };
    }
    if (status.roles.includes("duplicate")) {
      return {
        ...status,
        id: "status_same_work",
        name: "Same work",
        nameKey: "same work",
        color: "label-orange",
      };
    }
    return status;
  });
  return [
    ...statuses,
    {
      ...statuses[0]!,
      id: "status_archived_stage",
      name: "Archived stage",
      nameKey: "archived stage",
      category: "started",
      position: 8,
      color: "label-orange",
      roles: [],
      mergedIntoId: "status_shipped",
      deletedAt: NOW,
    },
  ];
}

async function createSeededSession(options: {
  readonly tasks: readonly TaskRow[];
  readonly role?: WorkspaceRole;
  readonly statuses?: readonly TaskStatusRow[];
}): Promise<WorkspaceSyncSession> {
  const session = openWorkspaceSyncSession({
    workspaceId: WORKSPACE.id,
    serviceOrigin: "https://api.sigo.sh",
    getToken: () => "test-token",
    collections: TASK_SYNC_COLLECTIONS,
    indexedDB: null,
    broadcastChannel: null,
    autoReconnect: false,
    connectWebSocket: () => new Promise(() => undefined),
    storage: {
      loadInitialState: async () => ({
        seq: 5,
        workspaceKey: WORKSPACE.key,
        role: options.role ?? "owner",
        collections: {
          [TASK_STATUSES_COLLECTION]: options.statuses ?? DEFAULT_TASK_STATUSES,
          [TASKS_COLLECTION]: options.tasks,
        },
      }),
      saveSnapshot: async () => undefined,
      saveDelta: async () => undefined,
      clear: async () => undefined,
    },
    outbox: {
      enqueue: async (input) => {
        const rawPayload =
          input.payload && typeof input.payload === "object"
            ? (input.payload as Record<string, unknown>)
            : {};
        const taskId = typeof rawPayload["id"] === "string" ? rawPayload["id"] : "t-41";
        if (input.type === "tasks.delete") {
          return {
            mutationId: input.mutationId,
            seq: 6,
            deduplicated: false,
            changes: [
              {
                seq: 6,
                collection: TASKS_COLLECTION,
                entityId: taskId,
                op: "delete",
                payload: null,
                actorAccountId: "acc-zio",
                createdAt: NOW,
              },
            ],
            result: {
              deleted: true,
              deletedAt: NOW,
              restoreDeadline: NOW + 30 * 86_400_000,
            },
          };
        }
        const existing =
          session.getCollection(tasksCollectionDescriptor).get(taskId) ??
          options.tasks.find((task) => task.id === taskId) ??
          makeTask({ id: taskId, title: "Updated" });
        return {
          mutationId: input.mutationId,
          seq: 6,
          deduplicated: false,
          changes: [
            {
              seq: 6,
              collection: TASKS_COLLECTION,
              entityId: taskId,
              op: "upsert",
              payload: existing,
              actorAccountId: "acc-zio",
              createdAt: NOW,
            },
          ],
          result: {
            task: existing,
          },
        };
      },
      pendingCount: () => 0,
    },
  });
  await session.localReady;
  return session;
}

function renderDetail(options: {
  readonly session: WorkspaceSyncSession;
  readonly task: TaskRow;
  readonly role?: WorkspaceRole;
  readonly members?: readonly WorkspaceMember[];
  readonly onCloseTask?: () => void;
  readonly eventsOverride?: readonly TaskEvent[];
  readonly forceNarrow?: boolean;
  readonly renderDescription?: TaskDetailViewProps["renderDescription"];
  readonly renderHistoryPanel?: TaskDetailViewProps["renderHistoryPanel"];
}) {
  const queryClient = createTestQueryClient();
  const workspace: Workspace = {
    ...WORKSPACE,
    role: options.role ?? "owner",
    canInvite: (options.role ?? "owner") !== "guest",
  };
  return render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceTasksSyncProvider
        workspace={workspace}
        members={options.members ?? MEMBERS}
        currentAccountId="acc-zio"
        sessionOverride={options.session}
      >
        <TaskDetailView
          task={options.task}
          onOpenTask={vi.fn()}
          onCloseTask={options.onCloseTask ?? vi.fn()}
          now={NOW}
          {...(options.eventsOverride !== undefined && { eventsOverride: options.eventsOverride })}
          {...(options.forceNarrow !== undefined && { forceNarrow: options.forceNarrow })}
          {...(options.renderDescription !== undefined && {
            renderDescription: options.renderDescription,
          })}
          {...(options.renderHistoryPanel !== undefined && {
            renderHistoryPanel: options.renderHistoryPanel,
          })}
        />
      </WorkspaceTasksSyncProvider>
    </QueryClientProvider>,
  );
}

describe("TaskDetailView", () => {
  const sessions: WorkspaceSyncSession[] = [];

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    for (const session of sessions) session.close();
    sessions.length = 0;
  });

  it("retries malformed known events and shows unfamiliar Activity as a plain line", async () => {
    const task = makeTask({ id: "t-41", title: "Fix Safari pay click" });
    const session = await createSeededSession({ tasks: [task] });
    sessions.push(session);
    const created = {
      id: "created",
      taskId: task.id,
      kind: "created",
      actorAccountId: "acc-mei",
      actorName: "Mei",
      fromValue: null,
      toValue: null,
      note: null,
      createdAt: NOW - 10 * 60_000,
    };
    vi.spyOn(session, "query")
      .mockResolvedValueOnce({
        events: [{ ...created, kind: "sub_tasks_added", payload: { subTasks: [] } }],
      })
      .mockResolvedValue({
        events: [
          created,
          {
            ...created,
            id: "future",
            kind: "future_event",
            createdAt: NOW - 5 * 60_000,
            payload: {
              subTasks: [{ id: "child", title: "Hidden", identifier: "PAY-42", depth: 1 }],
            },
            reason: "Hidden",
          },
          { ...created, id: "renamed", kind: "title_changed", toValue: "Checkout", createdAt: NOW },
          { ...created, id: "priority", kind: "priority_changed", toValue: "high", createdAt: NOW },
        ],
      });

    renderDetail({ session, task });
    const activity = within(screen.getByRole("region", { name: "Activity" }));
    expect(await activity.findByText("Could not load activity.")).toBeVisible();
    await userEvent.click(activity.getByRole("button", { name: "Retry" }));
    await activity.findByText("created the Task");
    expect(activity.getByText('renamed the Task to "Checkout"')).toBeVisible();
    expect(activity.queryByText("Could not load activity.")).toBeNull();
    const rows = activity.getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(rows[1]).toHaveTextContent("Mei made a change that this version of Sigo cannot show");
    expect(rows[1]).toHaveTextContent("5m");
    expect(rows[1]).not.toHaveTextContent("Hidden");
    expect(rows[1]?.querySelector("a, button, summary")).toBeNull();
  });

  it("renders breadcrumb, inline editable title with Undo/Cmd+Z, description markdown without heading, and properties", async () => {
    const task = makeTask({ id: "t-41", title: "Fix Safari pay click" });
    const session = await createSeededSession({ tasks: [task] });
    sessions.push(session);
    const onCloseTask = vi.fn();
    const user = userEvent.setup();

    renderDetail({ session, task, onCloseTask, eventsOverride: [] });

    // Breadcrumb returns to Task list when clicking Workspace name.
    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(breadcrumb).toHaveTextContent("Payments");
    expect(breadcrumb).toHaveTextContent("PAY-41");
    await user.click(within(breadcrumb).getByRole("button", { name: "Payments" }));
    expect(onCloseTask).toHaveBeenCalledTimes(1);

    // Description renders markdown & checklist items with NO visible "Description" heading (Decision 0075).
    const desc = screen.getByRole("region", { name: "Description" });
    expect(desc).toHaveTextContent("The pay button does not respond in Safari 17.");
    expect(within(desc).getByRole("img", { name: "Met" })).toBeVisible();
    expect(within(desc).getByRole("img", { name: "Not yet met" })).toBeVisible();
    expect(within(desc).queryByRole("heading", { name: "Description" })).toBeNull();

    // Right-hand Properties column shows Status, Priority, Owner, Due date, Created, Updated.
    const propsAside = screen.getByRole("complementary", { name: "Properties" });
    expect(propsAside).toHaveTextContent("Planned");
    expect(propsAside).toHaveTextContent("High");
    expect(propsAside).toHaveTextContent("Mei");
    expect(propsAside).toHaveTextContent("Dec 12");
    expect(within(propsAside).getByText("Created Dec 4 by Mei")).toBeVisible();
    expect(within(propsAside).getByText("Updated 9m ago")).toBeVisible();
    expect(within(propsAside).getByRole("button", { name: "Change labels" })).toBeVisible();

    // Inline title edit -> saves immediately in local collection + Undo toast + Cmd+Z reverts.
    await user.click(screen.getByRole("button", { name: "Fix Safari pay click" }));
    const titleInput = screen.getByRole("textbox", { name: "Task title" });
    await user.clear(titleInput);
    await user.type(titleInput, "Fix Safari 17 pay click{Enter}");

    expect(session.getCollection(tasksCollectionDescriptor).get("t-41")?.title).toBe(
      "Fix Safari 17 pay click",
    );
    expect(
      screen.getByText("PAY-41 renamed", { exact: true }).closest('[role="status"]'),
    ).toBeVisible();

    // Cmd+Z outside editable input reverts title.
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => {
      expect(session.getCollection(tasksCollectionDescriptor).get("t-41")?.title).toBe(
        "Fix Safari pay click",
      );
    });

    // Keyboard shortcut `A` opens Owner picker and excludes Guest.
    fireEvent.keyDown(window, { key: "a" });
    expect(await screen.findByRole("menuitem", { name: /Zio/ })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: /Sam Guest/ })).toBeNull();
    await user.keyboard("{Escape}");
  });

  it("folds Properties into chips beneath the title on narrow viewports", async () => {
    const task = makeTask({ id: "t-41", title: "Fix Safari pay click" });
    const session = await createSeededSession({ tasks: [task] });
    sessions.push(session);

    renderDetail({ session, task, eventsOverride: [], forceNarrow: true });

    expect(screen.queryByRole("complementary", { name: "Properties" })).toBeNull();
    const chipList = screen.getByRole("list", { name: "Properties" });
    expect(within(chipList).getByRole("button", { name: /Status: Planned/ })).toBeVisible();
    expect(within(chipList).getByRole("button", { name: /Priority: High/ })).toBeVisible();
    expect(within(chipList).getByRole("button", { name: /Owner: Mei/ })).toBeVisible();
    expect(within(chipList).getByRole("button", { name: /Due date: Dec 12/ })).toBeVisible();
    expect(within(chipList).getByRole("button", { name: "Change labels" })).toBeVisible();
  });

  it("renders all Activity event types, collapses > 3 consecutive system lines, and marks departed members as Former member", async () => {
    const task = makeTask({ id: "t-41", title: "Fix Safari pay click", ownerId: null });
    const session = await createSeededSession({ tasks: [task] });
    sessions.push(session);
    const user = userEvent.setup();

    const events: TaskEvent[] = [
      {
        id: "ev-1",
        taskId: "t-41",
        kind: "created",
        actorAccountId: "acc-departed",
        actorName: "Leen",
        fromValue: null,
        toValue: "Fix Safari pay click",
        note: null,
        createdAt: NOW - 5 * 86_400_000,
      },
      {
        id: "ev-2",
        taskId: "t-41",
        kind: "priority_changed",
        actorAccountId: "acc-mei",
        actorName: "Mei",
        fromValue: "none",
        toValue: "high",
        note: null,
        createdAt: NOW - 4 * 86_400_000,
      },
      {
        id: "ev-3",
        taskId: "t-41",
        kind: "due_date_changed",
        actorAccountId: "acc-mei",
        actorName: "Mei",
        fromValue: null,
        toValue: "2026-12-12",
        note: null,
        createdAt: NOW - 3 * 86_400_000,
      },
      {
        id: "ev-4",
        taskId: "t-41",
        kind: "owner_cleared",
        actorAccountId: null,
        actorName: null,
        fromValue: "acc-departed",
        toValue: null,
        note: formatOwnerClearedNote("Leen"),
        createdAt: NOW - 2 * 86_400_000,
      },
      {
        id: "ev-5",
        taskId: "t-41",
        kind: "status_changed",
        actorAccountId: "acc-zio",
        actorName: "Zio",
        fromValue: "status_planned",
        toValue: "status_accepted",
        note: MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
        createdAt: NOW - 300_000,
      },
    ];

    renderDetail({ session, task, eventsOverride: events });

    const activity = screen.getByRole("region", { name: "Activity" });
    // 5 consecutive system events -> collapses first 3 into "Show 3 earlier events", keeping last 2 visible.
    const foldButton = within(activity).getByRole("button", { name: /Show 3 earlier events/ });
    expect(foldButton).toBeVisible();
    expect(activity).toHaveTextContent("Owner cleared:");
    expect(activity).toHaveTextContent("Leen left the Workspace");
    expect(activity).toHaveTextContent("marked accepted without review");

    // Expanding reveals earlier events including departed member labeled "Former member".
    await user.click(foldButton);
    expect(within(activity).queryByRole("button", { name: /Show 3 earlier events/ })).toBeNull();
    expect(activity).toHaveTextContent("Leen");
    expect(activity).toHaveTextContent("Former member");
    expect(activity).toHaveTextContent("created the Task");
    expect(activity).toHaveTextContent("set priority to High");
    expect(activity).toHaveTextContent("set due date to Dec 12");
  });

  it("waits until pending Task number confirms before Copy ID and Copy link write to clipboard, and deletes immediately", async () => {
    const pendingTask = makeTask({
      id: "t-pending",
      number: null,
      identifier: null,
      title: "Offline checkout fix",
    });
    const session = await createSeededSession({ tasks: [pendingTask] });
    sessions.push(session);
    const onCloseTask = vi.fn();
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);

    renderDetail({ session, task: pendingTask, onCloseTask, eventsOverride: [] });

    // Breadcrumb shows muted pending identifier.
    expect(screen.getByLabelText("Number pending")).toHaveTextContent("PAY-\u2026");

    // Open More actions -> Copy ID while number is still pending.
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: /Copy ID/ }));

    // Must NOT write pending placeholder or UUID to clipboard yet!
    await Promise.resolve();
    expect(writeText).not.toHaveBeenCalled();

    // Server confirms PAY-55 -> clipboard now receives exact PAY-55!
    await act(async () => {
      await session.mutate({
        mutationId: "mut-confirm",
        type: "tasks.update",
        payload: { id: "t-pending" },
        optimistic: [
          {
            collection: TASKS_COLLECTION,
            op: "upsert",
            item: {
              ...pendingTask,
              number: 55,
              identifier: "PAY-55",
            },
          },
        ],
      });
    });

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("PAY-55");
    });

    writeText.mockClear();
    fireEvent.keyDown(window, { key: ".", metaKey: true });
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith("PAY-55"));

    // Delete Task deletes immediately and returns to Task list.
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: /Delete Task/ }));
    expect(onCloseTask).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(session.getCollection(tasksCollectionDescriptor).get("t-pending")).toBeUndefined();
    });
  });

  it("renders Guest detail view as plain text with zero pickers, no disabled controls, and no delete action", async () => {
    const task = makeTask({ id: "t-41", title: "Fix Safari pay click" });
    const session = await createSeededSession({ tasks: [task], role: "guest" });
    sessions.push(session);
    const user = userEvent.setup();

    renderDetail({ session, task, role: "guest", eventsOverride: [] });
    expect(screen.queryByRole("button", { name: "Change labels" })).toBeNull();

    // Heading is plain text (not a button/input).
    const heading = screen.getByRole("heading", { level: 1, name: "Fix Safari pay click" });
    expect(within(heading).queryByRole("button")).toBeNull();
    expect(within(heading).queryByRole("textbox")).toBeNull();

    // Properties aside has zero buttons and zero disabled controls.
    const propsAside = screen.getByRole("complementary", { name: "Properties" });
    expect(within(propsAside).queryAllByRole("button")).toHaveLength(0);
    expect(propsAside.querySelectorAll("[disabled]")).toHaveLength(0);
    expect(propsAside).toHaveTextContent("Planned");
    expect(propsAside).toHaveTextContent("High");
    expect(propsAside).toHaveTextContent("Mei");

    // Shortcuts S/P/A/Shift+D do nothing for Guests.
    fireEvent.keyDown(window, { key: "s" });
    expect(screen.queryByRole("menu")).toBeNull();

    // More actions only exposes copy items (no Copy branch name, Delete Task, or Cancel Task).
    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("menuitem", { name: /Copy link/ })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: /Copy ID/ })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: /Copy branch name/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /Delete Task/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /Cancel Task/ })).toBeNull();
  });

  it("renders Description history panel on narrow viewports and excludes Copy branch name from More actions", async () => {
    const task = makeTask({ id: "t-41", title: "Fix Safari pay click" });
    const session = await createSeededSession({ tasks: [task] });
    sessions.push(session);
    const user = userEvent.setup();

    renderDetail({
      session,
      task,
      forceNarrow: true,
      eventsOverride: [],
      renderHistoryPanel: ({ isNarrow, onClose }) => (
        <aside aria-label="Description history" data-narrow={String(isNarrow)}>
          <h2>Description history</h2>
          <button type="button" onClick={onClose}>
            Close description history
          </button>
        </aside>
      ),
    });

    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.queryByRole("menuitem", { name: /Copy branch name/ })).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: "Show description history" }));

    const historyPanel = screen.getByRole("complementary", { name: "Description history" });
    expect(historyPanel).toBeVisible();
    expect(historyPanel).toHaveAttribute("data-narrow", "true");

    await user.click(screen.getByRole("button", { name: "Close description history" }));
    expect(screen.queryByRole("complementary", { name: "Description history" })).toBeNull();
  });

  it("preserves departed assignee display name with Former member badge on owner_changed Activity events", async () => {
    const task = makeTask({ id: "t-41", title: "Fix Safari pay click", ownerId: null });
    const session = await createSeededSession({ tasks: [task] });
    sessions.push(session);

    const events: TaskEvent[] = [
      {
        id: "ev-assign-departed",
        taskId: "t-41",
        kind: "owner_changed",
        actorAccountId: "acc-zio",
        actorName: "Zio",
        fromValue: null,
        toValue: "acc-departed",
        nextOwnerName: "Leen",
        note: null,
        createdAt: NOW - 60_000,
      },
    ];

    renderDetail({ session, task, eventsOverride: events });

    const activity = screen.getByRole("region", { name: "Activity" });
    expect(activity).toHaveTextContent("Zio");
    expect(activity).toHaveTextContent("assigned to Leen");
    expect(activity).toHaveTextContent("Former member");
  });

  it("rewrites Desktop sigo-app:// Copy link URLs to shareable Web URLs while preserving Web origins", () => {
    expect(
      buildTaskShareUrl("sigo-app://web/?workspaces=ws-pay", "ws-pay", "PAY-41", {
        serviceOrigin: "https://api.sigo.sh",
      }),
    ).toBe("https://sigo.sh/?workspaces=ws-pay&task=PAY-41");

    expect(
      buildTaskShareUrl("sigo-app://web/", "ws-pay", "PAY-41", {
        serviceOrigin: "https://api.staging.sigo.sh",
      }),
    ).toBe("https://staging.sigo.sh/?workspaces=ws-pay&task=PAY-41");

    expect(
      buildTaskShareUrl("sigo-app://web/", "ws-pay", "PAY-41", {
        serviceOrigin: "https://sigo.selfhost.example",
      }),
    ).toBe("https://sigo.selfhost.example/?workspaces=ws-pay&task=PAY-41");

    expect(
      buildTaskShareUrl("sigo-app://web/", "ws-pay", "PAY-41", {
        serviceOrigin: "https://api.custom.example",
        webOrigin: "https://web.custom.example",
      }),
    ).toBe(
      "https://web.custom.example/?service=https%3A%2F%2Fapi.custom.example&workspaces=ws-pay&task=PAY-41",
    );

    expect(
      buildTaskShareUrl(
        "https://sigo.sh/?service=https%3A%2F%2Fapi.sigo.sh&document=doc",
        "ws-pay",
        "PAY-41",
        { serviceOrigin: "https://api.sigo.sh" },
      ),
    ).toBe("https://sigo.sh/?service=https%3A%2F%2Fapi.sigo.sh&workspaces=ws-pay&task=PAY-41");
  });

  it("exposes clean renderDescription and renderHistoryPanel seams for SIGO-655", async () => {
    const task = makeTask({ id: "t-41", title: "Fix Safari pay click" });
    const session = await createSeededSession({ tasks: [task] });
    sessions.push(session);
    const user = userEvent.setup();

    renderDetail({
      session,
      task,
      eventsOverride: [],
      renderDescription: ({ historyOpen }) => (
        <div data-testid="custom-collab-editor">
          {historyOpen ? "Previewing revision" : "Live collaborative editor"}
        </div>
      ),
      renderHistoryPanel: ({ onClose }) => (
        <aside aria-label="Description history">
          <h2>Description history</h2>
          <button type="button" onClick={onClose}>
            Close description history
          </button>
        </aside>
      ),
    });

    expect(screen.getByTestId("custom-collab-editor")).toHaveTextContent(
      "Live collaborative editor",
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Show description history" }));

    expect(screen.getByRole("complementary", { name: "Description history" })).toBeVisible();
    expect(screen.queryByRole("complementary", { name: "Properties" })).toBeNull();
    expect(screen.getByTestId("custom-collab-editor")).toHaveTextContent("Previewing revision");

    await user.click(screen.getByRole("button", { name: "Close description history" }));
    expect(screen.getByRole("complementary", { name: "Properties" })).toBeVisible();
  });

  it("cancels into the status holding the canceled role after role holders are renamed", async () => {
    const task = makeTask({ id: "t-41", title: "Fix Safari pay click", statusId: "status_todo" });
    const session = await createSeededSession({
      tasks: [task],
      statuses: roleReplacedStatuses(),
    });
    sessions.push(session);
    const user = userEvent.setup();

    renderDetail({ session, task, eventsOverride: [] });
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Cancel Task" }));

    await waitFor(() => {
      expect(session.getCollection(tasksCollectionDescriptor).get(task.id)?.statusId).toBe(
        "status_stopped",
      );
    });
    expect(document.querySelector('[data-slot="task-toast"]')).toHaveTextContent(
      "PAY-41 moved to Stopped",
    );
  });

  it("accepts a parent Task into the status holding the accepted role and names it from that status", async () => {
    const parent = makeTask({ id: "parent", title: "Parent Task", statusId: "status_todo" });
    const child = makeTask({
      id: "child",
      title: "Finished child",
      number: 42,
      identifier: "PAY-42",
      statusId: "status_shipped",
      parentTaskId: parent.id,
    });
    const session = await createSeededSession({
      tasks: [parent, child],
      statuses: roleReplacedStatuses(),
    });
    sessions.push(session);
    const user = userEvent.setup();

    renderDetail({ session, task: parent, eventsOverride: [] });
    const acceptButton = await screen.findByRole("button", { name: "Mark as Done" });
    await user.click(acceptButton);
    await waitFor(() => {
      expect(session.getCollection(tasksCollectionDescriptor).get(parent.id)?.statusId).toBe(
        "status_shipped",
      );
    });
  });

  it("treats selecting the resolved live status of a deleted-status Task as a no-op", async () => {
    const task = makeTask({
      id: "t-41",
      title: "Fix Safari pay click",
      statusId: "status_archived_stage",
    });
    const session = await createSeededSession({
      tasks: [task],
      statuses: roleReplacedStatuses(),
    });
    sessions.push(session);
    const user = userEvent.setup();

    renderDetail({ session, task, eventsOverride: [] });
    const propsAside = screen.getByRole("complementary", { name: "Properties" });
    expect(propsAside).toHaveTextContent("Done");
    await user.click(within(propsAside).getByRole("button", { name: "Status: Done" }));
    const picker = screen.getByRole("dialog", { name: "Change status" });
    await user.click(within(picker).getByRole("option", { name: "Done, current" }));

    expect(session.getCollection(tasksCollectionDescriptor).get(task.id)?.statusId).toBe(
      "status_archived_stage",
    );
    expect(document.querySelector('[data-slot="task-toast"]')).toBeNull();
  });

  it("shows the historical status name for deleted statuses in Activity", async () => {
    const task = makeTask({
      id: "t-41",
      title: "Fix Safari pay click",
      statusId: "status_shipped",
    });
    const session = await createSeededSession({
      tasks: [task],
      statuses: roleReplacedStatuses(),
    });
    sessions.push(session);
    renderDetail({
      session,
      task,
      eventsOverride: [
        {
          id: "ev-status",
          taskId: task.id,
          kind: "status_changed",
          actorAccountId: "acc-mei",
          actorName: "Mei",
          fromValue: "status_archived_stage",
          toValue: "status_shipped",
          note: null,
          createdAt: NOW - 60_000,
        },
      ],
    });

    const activity = screen.getByRole("region", { name: "Activity" });
    expect(activity).toHaveTextContent("moved from Archived stage to Done");
  });
});

describe("TaskDeletedView", () => {
  afterEach(() => cleanup());

  it("shows deleted Task copy, Former member label when departed, and Restore button only when authorized", async () => {
    const info: DeletedTaskInfo = {
      taskId: "t-41",
      number: 41,
      identifier: "PAY-41",
      title: "Fix Safari pay click",
      deletedBy: "acc-departed",
      deletedByName: "Leen",
      deletedAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      restoreDeadline: Date.UTC(2027, 0, 9, 12, 0, 0),
      canRestore: true,
    };
    const onRestore = vi.fn();
    const user = userEvent.setup();

    const { rerender } = render(
      <TaskDeletedView
        workspaceName="Payments"
        deletedInfo={info}
        members={MEMBERS}
        onCloseTask={vi.fn()}
        onRestore={onRestore}
      />,
    );

    expect(screen.getByRole("heading", { level: 1, name: "PAY-41 was deleted" })).toBeVisible();
    expect(
      screen.getByText(
        "Leen (Former member) deleted Fix Safari pay click on Dec 10. You can restore it until Jan 9.",
      ),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Restore" }));
    expect(onRestore).toHaveBeenCalledTimes(1);

    // Unauthorized member/guest sees no Restore button.
    rerender(
      <TaskDeletedView
        workspaceName="Payments"
        deletedInfo={{ ...info, deletedBy: "acc-mei", deletedByName: "Mei", canRestore: false }}
        members={MEMBERS}
        onCloseTask={vi.fn()}
        onRestore={onRestore}
      />,
    );
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    expect(
      screen.getByText(/Mei deleted Fix Safari pay click on Dec 10\..*until Jan 9\./),
    ).toBeVisible();
  });
});
