import { useStore } from "@sigo/state/react";
import type { SyncCollection } from "@sigo/sync-client";
import { resolveTaskStatus, type TaskRow, type TaskStatusRow } from "@sigo/tasks/contract";
import { createContext, use } from "react";

import type { taskLink } from "../workspaces/workspaces-links.ts";

// Whom and what a comment can name with `@` and `#` (decision 0215). The page that shows comments gives this
// to their fields and texts. Without it a mention reads as it was written.

export interface CommentPerson {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly isGuest: boolean;
}

export interface CommentTasks {
  /** Leads to a Task, or to one of its comments. */
  readonly linkTo: (taskKey: string, commentAddress?: string) => ReturnType<typeof taskLink>;
  /** The Task that is being discussed. It is not offered. */
  readonly currentId: string;
  readonly rows: Pick<
    SyncCollection<TaskRow>,
    "get" | "list" | "getState" | "getInitialState" | "subscribe"
  >;
  readonly statuses: readonly TaskStatusRow[];
}

export interface CommentReferences {
  /** Members of the Workspace, the people of this Task first. Empty while they are not known. */
  readonly people: readonly CommentPerson[];
  readonly currentAccountId: string | null;
  readonly tasks?: CommentTasks | undefined;
}

export const CommentReferencesContext = createContext<CommentReferences | null>(null);

export function useCommentReferences(): CommentReferences | null {
  return use(CommentReferencesContext);
}

/** A Task as it is now, or nothing when it was deleted. */
export function useReferencedTask({ rows }: CommentTasks, id: string): TaskRow | undefined {
  const row = useStore(rows, () => rows.get(id));
  return row?.deletedAt === null ? row : undefined;
}

export function taskStatusOf(tasks: CommentTasks, task: TaskRow): TaskStatusRow | undefined {
  return resolveTaskStatus(
    task.statusId,
    new Map(tasks.statuses.map((status) => [status.id, status])),
  );
}
