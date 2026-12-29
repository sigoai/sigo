import { useStore } from "@sigo/state/react";
import type { SyncCollection } from "@sigo/sync-client";
import type { ReactNode } from "react";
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

export type LinkableTask = {
  readonly id: string;
  readonly identifier: string | null;
  readonly number: number | null;
  readonly title: string;
  readonly statusId: string;
  readonly updatedAt: number;
  readonly deletedAt: number | null;
};
export interface CommentTasks {
  /** Leads to a Task, or to one of its comments. */
  readonly linkTo: (taskKey: string, commentAddress?: string) => ReturnType<typeof taskLink>;
  /** The Task that is being discussed. It is not offered. */
  readonly currentId: string | undefined;
  readonly rows: Pick<
    SyncCollection<LinkableTask>,
    "get" | "list" | "getState" | "getInitialState" | "subscribe"
  >;
  readonly statusName: (id: string) => string | undefined;
  readonly statusGlyph: (id: string) => ReactNode;
}

export interface CommentReferences {
  /** Members of the Workspace, the people of this Task first. Empty while they are not known. */
  readonly people: readonly CommentPerson[];
  readonly excludedMentionId: string | null;
  readonly tasks?: CommentTasks | undefined;
}

export const CommentReferencesContext = createContext<CommentReferences | null>(null);

export function useCommentReferences(): CommentReferences | null {
  return use(CommentReferencesContext);
}

/** A Task as it is now, or nothing when it was deleted. */
export function useReferencedTask({ rows }: CommentTasks, id: string): LinkableTask | undefined {
  const row = useStore(rows, () => rows.get(id));
  return row?.deletedAt === null ? row : undefined;
}
