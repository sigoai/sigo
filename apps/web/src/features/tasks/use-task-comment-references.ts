import type { DiscussionThread } from "@sigo/comments/client";
import { resolveTaskStatus, assigneeAccountId } from "@sigo/tasks/contract";
import type { TaskRow, TaskStatusRow } from "@sigo/tasks/contract";
import { tasksCollectionDescriptor } from "@sigo/tasks/headless";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import { createElement } from "react";

import type { CommentPerson, CommentReferences } from "../comments/comment-references.ts";
import { taskLink } from "../workspaces/workspaces-links.ts";
import { TaskStatusGlyph } from "./task-glyphs.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/** Members in the order of `@`: who made the Task and its Assignee, who has written on it, then the others. */
export function orderPeopleOfTask(
  members: readonly WorkspaceMember[],
  task: Pick<TaskRow, "createdBy" | "assignee"> | undefined,
  threads: readonly Pick<DiscussionThread, "comments">[],
): readonly CommentPerson[] {
  const assignee = task && assigneeAccountId(task.assignee);
  const involved = new Set(task ? [task.createdBy, ...(assignee ? [assignee] : [])] : []);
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

/** The people and Tasks available in a Task or Document discussion. */
export function useTaskCommentReferences(
  task: TaskRow | undefined,
  threads: readonly DiscussionThread[],
  statuses: readonly TaskStatusRow[],
  followers?: ReadonlySet<string>,
): CommentReferences {
  const { session, workspace, members, currentAccountId } = useWorkspaceTasksSession();
  const byId = new Map(statuses.map((status) => [status.id, status]));
  const people = orderPeopleOfTask(members, task, threads);
  return {
    people: followers
      ? people.toSorted((a, b) => Number(followers.has(b.id)) - Number(followers.has(a.id)))
      : people,
    excludedMentionId: task ? currentAccountId : null,
    tasks: {
      linkTo: (taskKey, commentAddress) => taskLink(workspace.address, taskKey, commentAddress),
      currentId: task?.id,
      rows: session.getCollection(tasksCollectionDescriptor),
      statusName: (id) => resolveTaskStatus(id, byId)?.name,
      statusGlyph: (id) =>
        createElement(TaskStatusGlyph, { status: resolveTaskStatus(id, byId), statuses }),
    },
  };
}
