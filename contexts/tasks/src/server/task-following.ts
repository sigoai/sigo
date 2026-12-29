import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import {
  setTaskFollowingInputSchema,
  type SetTaskFollowingResult,
} from "../contract/task-followers.ts";
import { requireLiveTask } from "./task-comment-subject.ts";
import { dropFollower, emitFollower, toFollower } from "./task-followers.ts";

/** Follows a Task or stops, because a person says so. It wins over every reason that `followTask` has. */
export function handleSetTaskFollowing(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): SetTaskFollowingResult {
  const parsed = setTaskFollowingInputSchema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task following.");
  const { taskId, following } = parsed.data;
  requireLiveTask(ctx, taskId);
  const follower = toFollower(taskId, ctx.actorAccountId);
  const isFollowing =
    ctx.tx.get(
      "SELECT 1 FROM task_followers WHERE task_id = ? AND account_id = ? AND following = 1",
      taskId,
      ctx.actorAccountId,
    ) !== undefined;
  // Written also when nothing changes for others: whoever says no before a reason comes means it.
  ctx.tx.run(
    `INSERT INTO task_followers (task_id, account_id, following) VALUES (?, ?, ?)
     ON CONFLICT DO UPDATE SET following = excluded.following`,
    taskId,
    ctx.actorAccountId,
    following ? 1 : 0,
  );
  if (following && !isFollowing) emitFollower(ctx, follower);
  if (!following && isFollowing) dropFollower(ctx, follower.id);
  return { following };
}
