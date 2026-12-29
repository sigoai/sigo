import { pushEnvelopeSchema, type WorkspacePushTarget } from "@sigo/notifications/contract";
import type { WorkspaceInboxOutput } from "@sigo/workspaces/contract";
import { dismissNotificationAsync, getPresentedNotificationsAsync } from "expo-notifications";

import { decodePush, findEnvelope, readAccountPushDevice } from "./push-notifications.ts";

/** Only inspect the current phone's direct account pushes. Computer reminders have their own Inbox. */
async function dismissWorkspacePresented(
  service: URL,
  stale: (target: WorkspacePushTarget) => boolean,
): Promise<void> {
  const device = await readAccountPushDevice();
  if (!device) return;
  const presented = await getPresentedNotificationsAsync();
  await Promise.allSettled(
    presented.map(async ({ request }) => {
      const envelope = pushEnvelopeSchema.safeParse(findEnvelope(request.content.data));
      if (!envelope.success || envelope.data.registration !== device) return;
      const { task: workspace } = await decodePush(envelope.data);
      if (workspace?.service === service.origin && stale(workspace))
        await dismissNotificationAsync(request.identifier);
    }),
  );
}

export function dismissReadTask(
  service: URL,
  workspaceId: string,
  taskId: string,
  through: number,
): Promise<void> {
  return dismissWorkspacePresented(
    service,
    (target) =>
      target.workspaceId === workspaceId &&
      target.taskId === taskId &&
      target.through !== undefined &&
      target.through <= through,
  );
}

/** An older Service or a truncated Workspace cannot tell us which alerts are stale. */
export async function clearStaleWorkspacePresented(
  service: URL,
  inbox:
    | (WorkspaceInboxOutput & {
        waiting?: readonly {
          workspace: { id: string };
          total: number;
          items: readonly { subject: { kind: string; id: string } }[];
        }[];
      })
    | undefined,
): Promise<void> {
  if (!inbox?.waiting) return;
  const groups = new Map(inbox.waiting.map((group) => [group.workspace.id, group]));
  await dismissWorkspacePresented(service, ({ workspaceId, taskId }) => {
    const group = groups.get(workspaceId);
    if (!group) return true;
    return (
      group.total === group.items.length &&
      !group.items.some(({ subject }) => subject.kind === "task" && subject.id === taskId)
    );
  });
}
