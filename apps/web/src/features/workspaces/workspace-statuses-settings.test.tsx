import { TASK_SYNC_COLLECTIONS, taskStatusesCollectionDescriptor } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  TASK_STATUSES_COLLECTION,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { Workspace, WorkspaceMember } from "@sigo/workspaces/contract";
import { openWorkspaceSyncSession, type WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceTasksSyncProvider } from "../tasks/workspace-tasks-sync-context.tsx";
import { WorkspaceStatusesSettings } from "./workspace-statuses-settings.tsx";

vi.mock("@tanstack/react-router", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
  return {
    ...actual,
    Link: ({
      children,
      to,
      params: _params,
      search: _search,
      ...props
    }: {
      children: ReactNode;
      to: string;
      params?: unknown;
      search?: unknown;
    }) => (
      <a href={to} {...props}>
        {children}
      </a>
    ),
  };
});

const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);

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

const MEMBERS: readonly WorkspaceMember[] = [
  {
    accountId: "acc-mei",
    name: "Mei",
    role: "owner",
    joinedAt: NOW - 86_400_000,
    via: "created",
    you: true,
  },
  {
    accountId: "acc-leen",
    name: "Leen",
    role: "member",
    joinedAt: NOW - 43_200_000,
    via: "invitation",
    you: false,
  },
];

function cloneStatus(status: TaskStatusRow): TaskStatusRow {
  return { ...status, roles: [...status.roles] };
}

const INITIAL_STATUSES: readonly TaskStatusRow[] = [
  ...DEFAULT_TASK_STATUSES.map(cloneStatus),
  {
    id: "status_next_up",
    name: "Next up",
    nameKey: "next up",
    description: "Picked for this week. Start these first.",
    color: "label-teal",
    category: "unstarted",
    position: 3,
    roles: [],
    mergedIntoId: null,
    deletedAt: null,
    createdBy: "acc-mei",
    updatedBy: "acc-mei",
    createdAt: NOW,
    updatedAt: NOW,
  },
];

const sessions: WorkspaceSyncSession[] = [];

afterEach(() => {
  cleanup();
  while (sessions.length > 0) sessions.pop()?.close();
});

async function createStatusSession(
  options: {
    readonly rejectUndoReason?: string | undefined;
  } = {},
): Promise<{
  readonly session: WorkspaceSyncSession;
  readonly setRejectUndoReason: (reason: string | undefined) => void;
  readonly status: (id: string) => TaskStatusRow | undefined;
}> {
  let rejectUndoReason = options.rejectUndoReason;
  let seq = 1;
  let session!: WorkspaceSyncSession;
  const base = new Map<string, TaskStatusRow>(
    INITIAL_STATUSES.map((status) => [status.id, cloneStatus(status)]),
  );
  const lastMove = new Map<string, { readonly role: string; readonly statusId: string }>();
  const change = (row: TaskStatusRow) => ({
    seq: (seq += 1),
    collection: TASK_STATUSES_COLLECTION,
    entityId: row.id,
    op: "upsert" as const,
    payload: row,
    actorAccountId: "acc-mei",
    createdAt: NOW,
  });
  session = openWorkspaceSyncSession({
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
        seq: 1,
        workspaceKey: WORKSPACE.key,
        role: "owner",
        collections: {
          [TASK_STATUSES_COLLECTION]: INITIAL_STATUSES,
          tasks: [],
        },
      }),
      saveSnapshot: async () => undefined,
      saveDelta: async () => undefined,
      clear: async () => undefined,
    },
    outbox: {
      enqueue: async (input) => {
        const collection = session.getCollection(taskStatusesCollectionDescriptor);
        if (input.type === "taskStatuses.moveRole") {
          const payload = input.payload as { readonly role: string; readonly statusId: string };
          const ids = (input.optimistic ?? [])
            .filter((op) => op.collection === TASK_STATUSES_COLLECTION && op.op === "patch")
            .map((op) => (op.op === "patch" ? op.id : ""));
          const rows = ids
            .map((id) => collection.get(id))
            .filter((row): row is TaskStatusRow => row !== undefined);
          for (const row of rows) {
            const next = cloneStatus(row);
            base.set(next.id, next);
          }
          lastMove.set(input.mutationId, { role: payload.role, statusId: payload.statusId });
          return {
            mutationId: input.mutationId,
            seq: (seq += 1),
            deduplicated: false,
            changes: rows.map(change),
            result: { ...payload, statuses: rows },
          };
        }
        if (input.type === "taskStatuses.undoRoleMove") {
          if (rejectUndoReason) throw { code: "CONFLICT", message: rejectUndoReason };
          const payload = input.payload as { readonly operationId: string };
          const ids = (input.optimistic ?? [])
            .filter((op) => op.collection === TASK_STATUSES_COLLECTION && op.op === "upsert")
            .map((op) => (op.op === "upsert" ? String(op.item["id"] ?? "") : ""));
          const rows = ids
            .map((id) => collection.get(id))
            .filter((row): row is TaskStatusRow => row !== undefined);
          for (const row of rows) {
            const next = cloneStatus(row);
            base.set(next.id, next);
          }
          const move = lastMove.get(payload.operationId);
          return {
            mutationId: input.mutationId,
            seq: (seq += 1),
            deduplicated: false,
            changes: rows.map(change),
            result: {
              role: move?.role ?? "new_task",
              statusId: move?.statusId ?? "status_next_up",
              statuses: rows,
            },
          };
        }
        throw new Error(`Unexpected mutation ${input.type}`);
      },
      pendingCount: () => 0,
    },
  });
  sessions.push(session);
  await session.localReady;
  return {
    session,
    setRejectUndoReason: (reason) => {
      rejectUndoReason = reason;
    },
    status: (id) => base.get(id),
  };
}

async function renderSettings(rejectUndoReason?: string) {
  const fixture = await createStatusSession(
    rejectUndoReason === undefined ? {} : { rejectUndoReason },
  );
  render(
    <WorkspaceTasksSyncProvider
      workspace={WORKSPACE}
      members={MEMBERS}
      currentAccountId="acc-mei"
      sessionOverride={fixture.session}
    >
      <WorkspaceStatusesSettings />
    </WorkspaceTasksSyncProvider>,
  );
  await screen.findByRole("heading", { name: "Sigo moves Tasks" });
  return fixture;
}

function statusRow(name: string) {
  return screen.getByRole("listitem", { name: new RegExp(`^${name},`) });
}

describe("WorkspaceStatusesSettings Sigo moves Tasks", () => {
  it("shows all seven roles, limits each picker, and moves and undoes the New Tasks role", async () => {
    const f = await renderSettings();
    expect(
      screen.getByText(
        "Where a Task goes when something happens to it. Anyone can still move it by hand.",
        { exact: true },
      ),
    ).toBeVisible();
    const expected = [
      ["New Tasks start in", "Planned", "Any Backlog or Unstarted status"],
      ["When a Bot starts work", "In progress", "Any Started status"],
      ["When review is requested", "In review", "Any Started status"],
      ["When changes are requested", "Changes requested", "Any Started status"],
      ["When work is accepted", "Accepted", "Any Completed status"],
      ["When a Task is canceled", "Canceled", "Any Canceled status"],
      ["When a Task is a duplicate", "Duplicate", "Any Canceled status"],
    ] as const;
    for (const [rowLabel, holder, allowed] of expected) {
      expect(screen.getByRole("button", { name: `${rowLabel}: ${holder}` })).toBeVisible();
      expect(screen.getAllByText(allowed).length).toBeGreaterThan(0);
    }
    expect(within(statusRow("Planned")).getByText("New Tasks")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "New Tasks start in: Planned" }));
    const picker = screen.getByRole("dialog", { name: "New Tasks start in" });
    const input = within(picker).getByRole("combobox", { name: "New Tasks start in…" });
    await waitFor(() => expect(input).toHaveFocus());
    expect(within(picker).getByRole("option", { name: "Backlog" })).toBeVisible();
    expect(within(picker).getByRole("option", { name: "Planned, current" })).toBeVisible();
    expect(within(picker).getByRole("option", { name: "Next up" })).toBeVisible();
    expect(within(picker).queryByRole("option", { name: /In progress/ })).toBeNull();
    expect(within(picker).queryByRole("option", { name: /Accepted/ })).toBeNull();
    expect(
      within(picker).getByText("New Tasks can only start in a Backlog or Unstarted status."),
    ).toBeVisible();
    expect(within(picker).getByRole("img", { name: "Current" })).toBeVisible();

    fireEvent.click(within(picker).getByRole("option", { name: "Next up" }));
    expect(screen.queryByRole("dialog", { name: "New Tasks start in" })).toBeNull();
    const notice = document.querySelector('[data-slot="workspace-status-notice"]');
    expect(notice).not.toBeNull();
    expect(notice).toHaveTextContent("New Tasks now start in Next up");
    expect(screen.getByRole("button", { name: "New Tasks start in: Next up" })).toBeVisible();
    expect(within(statusRow("Planned")).queryByText("New Tasks")).toBeNull();
    expect(within(statusRow("Next up")).getByText("New Tasks")).toBeVisible();
    expect(f.status("status_next_up")?.roles).toEqual(["new_task"]);

    const undo = notice?.querySelector("button[aria-keyshortcuts='Meta+Z']");
    expect(undo).not.toBeNull();
    fireEvent.click(undo as Element);
    await waitFor(() =>
      expect(document.querySelector('[data-slot="workspace-status-notice"]')).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "New Tasks start in: Planned" })).toBeVisible();
    expect(within(statusRow("Planned")).getByText("New Tasks")).toBeVisible();
    expect(within(statusRow("Next up")).queryByText("New Tasks")).toBeNull();
    expect(f.status("status_planned")?.roles).toEqual(["new_task"]);
    expect(f.status("status_next_up")?.roles).toEqual([]);
  });

  it("shows review role copy and keeps Could not undo as an alert with the server mover reason", async () => {
    const f = await renderSettings("Mei moved Review requests after you did. Nothing changed.");
    fireEvent.click(screen.getByRole("button", { name: "When review is requested: In review" }));
    const picker = screen.getByRole("dialog", { name: "When review is requested" });
    expect(within(picker).getByRole("option", { name: "In progress" })).toBeVisible();
    expect(within(picker).getByRole("option", { name: "In review, current" })).toBeVisible();
    expect(within(picker).getByRole("option", { name: "Changes requested" })).toBeVisible();
    expect(within(picker).queryByRole("option", { name: /Planned/ })).toBeNull();
    expect(
      within(picker).getByText("Review requests can only go to a Started status."),
    ).toBeVisible();
    fireEvent.click(within(picker).getByRole("option", { name: "In progress" }));
    const notice = document.querySelector('[data-slot="workspace-status-notice"]');
    expect(notice).toHaveTextContent("Review requests now go to In progress");
    expect(f.status("status_in_progress")?.roles).toEqual(["work_started", "review_requested"]);

    f.setRejectUndoReason("Mei moved Review requests after you did. Nothing changed.");
    const undo = notice?.querySelector("button[aria-keyshortcuts='Meta+Z']");
    fireEvent.click(undo as Element);
    await waitFor(() => {
      expect(
        document.querySelector('[data-slot="workspace-status-notice"] [role="alert"]'),
      ).toHaveTextContent("Could not undo");
    });
    const refused = document.querySelector('[data-slot="workspace-status-notice"]');
    expect(refused).toHaveTextContent("Mei moved Review requests after you did. Nothing changed.");
    expect(within(refused as HTMLElement).queryByRole("button", { name: /Undo/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "When review is requested: In progress" }),
    ).toBeVisible();
  });
});
