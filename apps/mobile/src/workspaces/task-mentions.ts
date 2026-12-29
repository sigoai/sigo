import type { WorkspaceInboxWaiting } from "@sigo/workspaces/contract";

import type { PushInbox } from "../app-signals.ts";

export type TaskTarget = NonNullable<PushInbox["task"]>;

/** Documents have no mobile thread yet. Sort after combining groups to interleave Workspaces. */
export function taskMentions(groups: readonly WorkspaceInboxWaiting[]) {
  const rows = groups
    .flatMap(({ items }) => items)
    .flatMap((item) => {
      // Assignment targets join the mobile list in SIGO-1541.
      if (item.reason !== "mention" || item.subject.kind !== "task") return [];
      return [{ ...item, subject: item.subject }];
    })
    .sort((a, b) => a.since - b.since);
  const overflow = groups.filter(({ total, items }) => total > items.length);
  const count =
    rows.length + overflow.reduce((sum, group) => sum + group.total - group.items.length, 0);
  return { rows, overflow, count };
}

export type TaskMentions = ReturnType<typeof taskMentions>;
