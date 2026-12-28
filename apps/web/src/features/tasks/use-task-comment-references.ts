import type { TaskDiscussionThread } from "@sigo/tasks/client";
import type { TaskRow, TaskStatusRow } from "@sigo/tasks/contract";
import { tasksCollectionDescriptor } from "@sigo/tasks/headless";
import type { WorkspaceMember } from "@sigo/workspaces/contract";

import type { CommentPerson, CommentReferences } from "../comments/comment-references.ts";
import { taskLink } from "../workspaces/workspaces-links.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/** Members in the order of `@`: who made and owns the Task, who has written on it, then the others. */
export function orderPeopleOfTask(
  members: readonly WorkspaceMember[],
  task: Pick<TaskRow, "createdBy" | "ownerId">,
  threads: readonly Pick<TaskDiscussionThread, "comments">[],
): readonly CommentPerson[] {
  const involved = new Set([task.createdBy, ...(task.ownerId === null ? [] : [task.ownerId])]);
  for (const { comments } of threads) for (const { authorId } of comments) involved.add(authorId);
  const byId = new Map(members.map((member) => [member.accountId, member]));
  const first = [...involved].flatMap((id) => byId.get(id) ?? []);
  const others = members
    .filter(({ accountId }) => !involved.has(accountId))
    .toSorted((a, b) => a.name.localeCompare(b.name));
  return [...first, ...others].map(({ accountId, name, email = "", role }) => ({
    id: accountId,
    name: name.trim() || email || "Member",
    email,
    isGuest: role === "guest",
  }));
}

/** What a comment on this Task can name. */
export function useTaskCommentReferences(
  task: TaskRow,
  threads: readonly TaskDiscussionThread[],
  statuses: readonly TaskStatusRow[],
): CommentReferences {
  const { session, workspace, members, currentAccountId } = useWorkspaceTasksSession();
  return {
    people: orderPeopleOfTask(members, task, threads),
    currentAccountId,
    tasks: {
      linkTo: (taskKey, commentAddress) => taskLink(workspace.id, taskKey, commentAddress),
      currentId: task.id,
      rows: session.getCollection(tasksCollectionDescriptor),
      statuses,
    },
  };
}
