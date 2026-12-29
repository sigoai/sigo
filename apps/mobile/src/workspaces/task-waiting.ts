import type { WorkspaceInboxWaiting } from "@sigo/workspaces/contract";

import type { PushInbox } from "../app-signals.ts";

export type TaskTarget = NonNullable<PushInbox["task"]> & { taskId: string };

/** Documents have no mobile thread yet. Sort after combining groups to interleave Workspaces. */
export function taskWaiting(groups: readonly WorkspaceInboxWaiting[]) {
  const rows = groups
    .flatMap(({ items }) => items)
    .flatMap((item) => {
      if (item.subject.kind !== "task") return [];
      return [{ ...item, subject: item.subject }];
    })
    .sort((a, b) => a.since - b.since);
  const overflow = groups.filter(({ total, items }) => total > items.length);
  const count =
    rows.length + overflow.reduce((sum, group) => sum + group.total - group.items.length, 0);
  return { rows, overflow, count };
}

export type TaskWaiting = ReturnType<typeof taskWaiting>;
