import { WorkspaceStoreError } from "@sigo/workspaces/server";

import {
  subjectKey,
  setFollowingInputSchema,
  type SetFollowingResult,
} from "../contract/followers.ts";
import { dropFollower, emitFollower, toFollower } from "./followers.ts";
import type { CommentContext } from "./subject.ts";

/** Follows a subject or stops, because a person says so. It wins over every reason that `followSubject` has. */
export function handleSetFollowing(ctx: CommentContext, raw: unknown): SetFollowingResult {
  const parsed = setFollowingInputSchema.safeParse(raw);
  if (!parsed.success)
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid following choice.");
  const { subject, following } = parsed.data;
  ctx.subjects.requireLive(ctx, subject);
  const follower = toFollower(subject, ctx.actorAccountId);
  const isFollowing =
    ctx.tx.get(
      "SELECT 1 FROM comment_followers WHERE subject_key = ? AND account_id = ? AND following = 1",
      subjectKey(subject),
      ctx.actorAccountId,
    ) !== undefined;
  // Written also when nothing changes for others: whoever says no before a reason comes means it.
  ctx.tx.run(
    `INSERT INTO comment_followers (subject_key, account_id, following) VALUES (?, ?, ?)
     ON CONFLICT DO UPDATE SET following = excluded.following`,
    subjectKey(subject),
    ctx.actorAccountId,
    following ? 1 : 0,
  );
  if (following && !isFollowing) emitFollower(ctx, follower);
  if (!following && isFollowing) dropFollower(ctx, follower.id);
  return { following };
}
