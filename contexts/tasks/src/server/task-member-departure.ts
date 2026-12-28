import type { WorkspaceSystemTxContext } from "@sigo/workspaces/server";

import { forgetTaskFollower } from "./task-followers.ts";
import { forgetTaskUpdates } from "./task-updates.ts";
import { deletePrivateTaskViews } from "./task-view-store.ts";

/** A departing member keeps no private Views, follows or updates. */
export function releaseTasksOfMember(ctx: WorkspaceSystemTxContext, accountId: string): void {
  deletePrivateTaskViews(ctx, accountId);
  forgetTaskFollower(ctx, accountId);
  forgetTaskUpdates(ctx, accountId);
}
