import type {
  WorkspaceInboxOutput,
  WorkspaceInboxReview,
  WorkspaceInboxWaiting,
  WorkspaceInboxWaitingItem,
} from "./inbox.ts";

// Everything that waits for a person is one list for each Workspace. On the wire the reviews stand apart,
// because installed clients refuse a reason in `waiting` that they do not know (ADR-0125, ADR-0132).

type WaitingFields = Pick<WorkspaceInboxOutput, "waiting" | "waitingMentions" | "waitingReviews">;

const isReview = (item: WorkspaceInboxWaitingItem): item is WorkspaceInboxReview =>
  item.reason === "review";

export function workspaceInboxWaitingFields(
  groups: readonly WorkspaceInboxWaiting[],
): Required<Pick<WaitingFields, "waiting" | "waitingReviews">> {
  return {
    waiting: groups.flatMap(({ workspace, total, items }) => {
      const known = items.filter((item) => item.reason !== "review");
      if (known.length === 0) return [];
      return [{ workspace, total: total - (items.length - known.length), items: known }];
    }),
    waitingReviews: groups.flatMap(({ items }) => items.filter(isReview)),
  };
}

function groupOf(item: WorkspaceInboxWaitingItem): WorkspaceInboxWaiting {
  return { workspace: item.workspace, total: 1, items: [item] };
}

/** What `workspaceInboxWaitingFields` took apart, as one list for each Workspace again. */
export function readWorkspaceInboxWaiting(inbox: WaitingFields): readonly WorkspaceInboxWaiting[] {
  const mentions = (inbox.waitingMentions ?? []).map((mention) =>
    groupOf(Object.assign({ reason: "mention" as const }, mention)),
  );
  const groups = new Map<string, WorkspaceInboxWaiting>();
  for (const group of [
    ...(inbox.waiting ?? mentions),
    ...(inbox.waitingReviews ?? []).map(groupOf),
  ]) {
    const { workspace, total, items } = group;
    const known = groups.get(workspace.id);
    groups.set(
      workspace.id,
      known
        ? {
            workspace,
            total: known.total + total,
            items: [...known.items, ...items].sort((a, b) => a.since - b.since),
          }
        : group,
    );
  }
  return [...groups.values()];
}
