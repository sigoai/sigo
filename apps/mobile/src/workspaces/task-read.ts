import { MARK_UPDATES_READ_MUTATION, type CommentSubject } from "@sigo/comments/contract";
import type { createWorkspaceHttpClient } from "@sigo/workspaces/client";
import { randomUUID } from "expo-crypto";

import { readAccountPushDevice } from "../push-notifications.ts";
import { dismissReadTask } from "./workspace-notifications.ts";

export async function markTaskRead(
  http: ReturnType<typeof createWorkspaceHttpClient>,
  service: URL,
  workspaceId: string,
  subject: CommentSubject,
  commentIds: string[] | undefined,
  through: number,
  signal: AbortSignal,
  heading: boolean,
): Promise<void> {
  const deviceId = await readAccountPushDevice().catch(() => undefined);
  if (signal.aborted) return;
  await http.mutate({
    type: MARK_UPDATES_READ_MUTATION,
    mutationId: randomUUID(),
    payload: {
      subjects: [subject],
      ...(commentIds && { commentIds }),
      ...(heading && { heading }),
      through,
      ...(deviceId && { deviceId }),
    },
  });
  void dismissReadTask(service, workspaceId, subject, through, commentIds, heading).catch(
    () => undefined,
  );
}
