import type { CommentSubject } from "@sigo/comments/contract";
import {
  pushEnvelopeSchema,
  type WorkspacePushPayload,
  type WorkspacePushTarget,
} from "@sigo/notifications/contract";
import { readWorkspaceInboxWaiting, type WorkspaceInboxOutput } from "@sigo/workspaces/contract";
import { dismissNotificationAsync, getPresentedNotificationsAsync } from "expo-notifications";

import { decodePush, findEnvelope, readAccountPushDevice } from "../push-notifications.ts";

/** Only inspect the current phone's direct account pushes. Computer reminders have their own Inbox. */
async function dismissWorkspacePresented(
  service: URL,
  stale: (target: WorkspacePushTarget) => boolean,
  staleMembership?: (target: WorkspacePushPayload) => boolean,
): Promise<void> {
  const device = await readAccountPushDevice();
  if (!device) return;
  const presented = await getPresentedNotificationsAsync();
  await Promise.allSettled(
    presented.map(async ({ request }) => {
      const envelope = pushEnvelopeSchema.safeParse(findEnvelope(request.content.data));
      if (!envelope.success || envelope.data.registration !== device) return;
      const { task, workspace } = await decodePush(envelope.data);
      if (
        (task?.service === service.origin && stale(task)) ||
        (workspace?.service === service.origin && staleMembership?.(workspace))
      )
        await dismissNotificationAsync(request.identifier);
    }),
  );
}

export function dismissReadTask(
  service: URL,
  workspaceId: string,
  subject: CommentSubject,
  through: number,
  commentIds?: readonly string[],
  heading = false,
): Promise<void> {
  return dismissWorkspacePresented(
    service,
    (target) =>
      target.workspaceId === workspaceId &&
      (subject.kind === "task" ? target.taskId : target.documentId) === subject.id &&
      (target.commentId === null
        ? heading || !commentIds
        : (commentIds?.includes(target.commentId) ?? !heading)) &&
      target.through !== undefined &&
      target.through <= through,
  );
}

/** An older Service or a truncated Workspace cannot tell us which alerts are stale. */
export async function clearStaleWorkspacePresented(
  service: URL,
  inbox: WorkspaceInboxOutput | undefined,
): Promise<void> {
  if (!inbox) return;
  const groups = new Map(
    readWorkspaceInboxWaiting(inbox).map((group) => [group.workspace.id, group]),
  );
  await dismissWorkspacePresented(
    service,
    ({ workspaceId, taskId, documentId }) => {
      if (!inbox.waiting) return false;
      const group = groups.get(workspaceId);
      if (!group) return true;
      return (
        group.total === group.items.length &&
        !group.items.some(({ subject, reason }) =>
          documentId
            ? subject.kind === "document" && subject.id === documentId
            : taskId === null
              ? reason === "assignment"
              : subject.kind === "task" && subject.id === taskId,
        )
      );
    },
    (target) => {
      const id = target.kind === "workspace_invitation" ? target.invitationId : target.transferId;
      return !inbox.items.some(
        (item) => item.id === id && item.workspace.id === target.workspaceId,
      );
    },
  );
}
