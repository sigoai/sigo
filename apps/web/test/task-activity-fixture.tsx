import type { SubjectUpdate } from "@sigo/comments/contract";
import type { CommentRow, CommentReaction, CommentThread } from "@sigo/comments/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import type { TaskEvent } from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceRole } from "@sigo/workspaces/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, vi } from "vitest";

import { TaskDetailView } from "../src/features/tasks/task-detail-view.tsx";
import {
  MEMBERS,
  NOW,
  WORKSPACE,
  createSeededSession,
  makeTask,
} from "../src/features/tasks/task-list-test-fixture.tsx";
import { WorkspaceTasksSyncProvider } from "../src/features/tasks/workspace-tasks-sync-context.tsx";

export const TASK = makeTask({ id: "t-1", title: "Fix Safari pay click", createdBy: "acc-mei" });

export interface TaskPageProps {
  readonly height?: number;
  readonly width?: number;
  readonly role?: WorkspaceRole;
  readonly offline?: boolean;
  readonly members?: readonly WorkspaceMember[];
  readonly resolution?: CommentThread["resolution"];
  readonly reactions?: readonly CommentReaction[];
  /** Account ids of who follows the Task. */
  readonly followers?: readonly string[];
  readonly history?: readonly TaskEvent[];
  /** What is new on the Task for the person who opens it. */
  readonly update?: SubjectUpdate;
  /** The comment that a link leads to. */
  readonly linked?: string;
  /** The device has everything that was said. */
  readonly synced?: boolean;
  /** Draws as a page does, over several frames. Otherwise all of it is there at once. */
  readonly unhurried?: boolean;
}

function drawAsPage(page: ReactNode) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  root.render(page);
  onTestFinished(() => root.unmount());
  return { rerender: (next: ReactNode) => root.render(next) };
}

/** The page of `TASK` with these comments, for a test that puts it somewhere itself. */
export async function taskPage(comments: readonly CommentRow[], initial: TaskPageProps = {}) {
  const session = await createSeededSession({
    tasks: [TASK],
    comments,
    ...(initial.followers && { followers: initial.followers }),
    ...(initial.update && { updates: [initial.update] }),
    ...(initial.role && { role: initial.role }),
    ...(initial.reactions && { reactions: initial.reactions }),
    // Of the thread that the first comment opens.
    ...(initial.resolution &&
      comments[0] && { resolutions: { [comments[0].id]: initial.resolution } }),
  });
  onTestFinished(() => session.session.close());
  let hasEverything = initial.synced ?? false;
  const listeners = new Set<() => void>();
  const override: typeof session.session = {
    ...session.session,
    getStatus: () => (hasEverything ? "synced" : session.session.getStatus()),
    subscribe: (listener) => {
      listeners.add(listener);
      const stop = session.session.subscribe(listener);
      return () => {
        listeners.delete(listener);
        stop();
      };
    },
  };
  /** The device has everything now. */
  const sync = () =>
    act(() => {
      hasEverything = true;
      for (const listener of listeners) listener();
    });
  const client = createTestQueryClient();
  const page = (props: TaskPageProps) => (
    <QueryClientProvider client={client}>
      <WorkspaceTasksSyncProvider
        workspace={{ ...WORKSPACE, role: props.role ?? "owner" }}
        members={props.members ?? MEMBERS}
        currentAccountId="acc-zio"
        sessionOverride={override}
        initialOffline={props.offline ?? false}
      >
        <div style={{ display: "flex", height: props.height ?? 700, width: props.width ?? 1100 }}>
          <TaskDetailView
            task={TASK}
            linkedCommentId={props.linked}
            onOpenTask={vi.fn()}
            onCloseTask={vi.fn()}
            now={NOW}
            eventsOverride={props.history ?? []}
          />
        </div>
      </WorkspaceTasksSyncProvider>
    </QueryClientProvider>
  );
  return {
    ...session,
    /** The one that the page uses. */
    session: override,
    sync,
    page,
  };
}

/** Opens the page of `TASK` with these comments. */
export async function openTask(comments: readonly CommentRow[], initial: TaskPageProps = {}) {
  const { page, ...task } = await taskPage(comments, { ...initial, synced: false });
  const { rerender } = initial.unhurried ? drawAsPage(page(initial)) : render(page(initial));
  // The connection comes after the page.
  if (initial.synced) task.sync();
  return {
    ...task,
    /** Leaves the page and comes back to it. */
    reopen: () => {
      rerender(<div />);
      rerender(page(initial));
    },
    show: (props: TaskPageProps) => rerender(page({ ...initial, ...props })),
  };
}
