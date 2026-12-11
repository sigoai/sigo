import { TASK_SYNC_COLLECTIONS } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  TASKS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  type TaskRow,
} from "@sigo/tasks/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { openWorkspaceSyncSession, type WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Command, CommandList } from "../../ui/index.ts";
import {
  clearActiveWorkspaceTasksBridge,
  setActiveWorkspaceTasksBridge,
} from "./active-workspace-tasks-bridge.ts";
import {
  TaskCommandSearchSections,
  WorkspacePaletteScopeBadge,
  highlightQueryTokens,
  useTaskSearchPalette,
} from "./task-command-search.tsx";

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

const WORKSPACE: Workspace = {
  id: "ws-pay",
  name: "Payments",
  key: "PAY",
  color: "tile-1",
  role: "owner",
  memberCount: 2,
  membersCanInvite: true,
  canInvite: true,
  version: 1,
  createdAt: NOW - 86_400_000,
  updatedAt: NOW - 86_400_000,
};

function makeTask(
  overrides: Partial<TaskRow> & { readonly id: string; readonly title: string },
): TaskRow {
  return {
    number: 41,
    identifier: "PAY-41",
    statusId: "status_in_review",
    priority: "high",
    ownerId: "acc-mei",
    dueDate: null,
    descriptionMarkdown: "",
    descriptionSource: "markdown",
    projectId: null,
    parentTaskId: null,
    createdBy: "acc-mei",
    createdAt: NOW - 86_400_000,
    updatedAt: NOW - 60_000,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

function Harness({
  query,
  onSelectTask,
  onCreateTask,
}: {
  readonly query: string;
  readonly onSelectTask: (workspaceId: string, taskKey: string) => void;
  readonly onCreateTask: (title: string) => void;
}) {
  const palette = useTaskSearchPalette(query);
  if (!palette) return null;
  return (
    <div>
      <WorkspacePaletteScopeBadge name={palette.workspaceName} color={palette.workspaceColor} />
      <Command shouldFilter={false}>
        <CommandList>
          <TaskCommandSearchSections
            palette={palette}
            query={query}
            onSelectTask={onSelectTask}
            onCreateTask={onCreateTask}
          />
        </CommandList>
      </Command>
    </div>
  );
}

describe("TaskCommandSearch", () => {
  const sessions: WorkspaceSyncSession[] = [];

  afterEach(() => {
    cleanup();
    for (const s of sessions) {
      clearActiveWorkspaceTasksBridge(s);
      s.close();
    }
    sessions.length = 0;
  });

  it("splits text into highlighted segments for multi-word queries", () => {
    expect(highlightQueryTokens("Fix Safari pay click", "safari click")).toEqual([
      { text: "Fix ", hit: false },
      { text: "Safari", hit: true },
      { text: " pay ", hit: false },
      { text: "click", hit: true },
    ]);
  });

  it("finds Tasks by title and description-only keywords offline, highlights hits, and handles no-match New Task fallback", async () => {
    const tasks: TaskRow[] = [
      makeTask({
        id: "t-41",
        number: 41,
        identifier: "PAY-41",
        title: "Fix Safari pay click",
        statusId: "status_in_review",
        descriptionMarkdown: "Customers on Safari 17 cannot complete payment.",
      }),
      makeTask({
        id: "t-37",
        number: 37,
        identifier: "PAY-37",
        title: "Checkout button redesign",
        statusId: "status_accepted",
        descriptionMarkdown: "Double click guard with idempotency-backoff kept for Safari.",
      }),
    ];
    const session = openWorkspaceSyncSession({
      workspaceId: WORKSPACE.id,
      serviceOrigin: "https://api.sigo.sh",
      getToken: () => "tok",
      collections: TASK_SYNC_COLLECTIONS,
      indexedDB: null,
      broadcastChannel: null,
      autoReconnect: false,
      connectWebSocket: () => new Promise(() => undefined),
      storage: {
        loadInitialState: async () => ({
          seq: 5,
          workspaceKey: WORKSPACE.key,
          role: "owner",
          collections: {
            [TASK_STATUSES_COLLECTION]: DEFAULT_TASK_STATUSES,
            [TASKS_COLLECTION]: tasks,
          },
        }),
        saveSnapshot: async () => undefined,
        saveDelta: async () => undefined,
        clear: async () => undefined,
      },
    });
    await session.localReady;
    sessions.push(session);

    const openNewTask = vi.fn();
    setActiveWorkspaceTasksBridge({
      workspace: WORKSPACE,
      session,
      canMutate: true,
      openNewTask,
    });

    const onSelectTask = vi.fn();
    const onCreateTask = vi.fn();
    const user = userEvent.setup();

    // 1. Description-only keyword matches PAY-37 with highlighted snippet.
    const { rerender } = render(
      <Harness
        query="idempotency-backoff"
        onSelectTask={onSelectTask}
        onCreateTask={onCreateTask}
      />,
    );

    expect(screen.getByText("Payments")).toBeVisible();
    expect(screen.getByText("PAY-37")).toBeVisible();
    expect(screen.getByText("Checkout button redesign")).toBeVisible();
    expect(screen.getByText("Accepted")).toBeVisible();
    const marks = document.querySelectorAll('mark[data-slot="palette-hit"]');
    expect(marks.length).toBeGreaterThan(0);
    expect(marks[0]?.textContent).toBe("idempotency-backoff");

    await user.click(screen.getByText("Checkout button redesign"));
    expect(onSelectTask).toHaveBeenCalledWith("ws-pay", "PAY-37");

    // 2. No-match state offers `New Task "<query>"`.
    rerender(
      <Harness
        query="refund webhook retries"
        onSelectTask={onSelectTask}
        onCreateTask={onCreateTask}
      />,
    );

    expect(
      screen.getByText("No Tasks match \u201Crefund webhook retries\u201D in Payments."),
    ).toBeVisible();
    await user.click(screen.getByText("New Task \u201Crefund webhook retries\u201D"));
    expect(onCreateTask).toHaveBeenCalledWith("refund webhook retries");
  });
});
