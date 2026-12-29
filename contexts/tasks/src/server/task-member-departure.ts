import { forgetFollower, forgetUpdates } from "@sigo/comments/server";
import type { WorkspaceSystemTxContext } from "@sigo/workspaces/server";

import { deletePrivateTaskViews } from "./task-view-store.ts";

/** A departing member keeps no private Views, follows or updates. */
export function releaseTasksOfMember(ctx: WorkspaceSystemTxContext, accountId: string): void {
  deletePrivateTaskViews(ctx, accountId);
  forgetFollower(ctx, accountId);
  forgetUpdates(ctx, accountId);
}
