import { and, eq, gt, isNull, or } from "drizzle-orm";

import { isInviteLinkToken } from "../contract.ts";
import { hashInvitationToken } from "../domain/invitation-token.ts";
import { larkAvailable } from "./lark-admission.ts";
import { workspaceLarkApps } from "./lark-schema.ts";
import { workspaceInviteLinks, workspaceInvitations, workspaces } from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

// Only a live invitation or Invite link can discover a Workspace's sign-in app.
export async function larkTarget(
  db: WorkspacesDatabase,
  token: string,
): Promise<{ target: string; connection: string } | undefined> {
  const hash = await hashInvitationToken(token);
  const now = Date.now();
  const link = isInviteLinkToken(token);
  const source = link ? workspaceInviteLinks : workspaceInvitations;
  const [row] = await db
    .select({
      target: workspaces.id,
      connection: workspaceLarkApps.connectionId,
    })
    .from(workspaces)
    .innerJoin(workspaceLarkApps, eq(workspaceLarkApps.workspaceId, workspaces.id))
    .innerJoin(source, eq(source.workspaceId, workspaces.id))
    .where(
      and(
        isNull(workspaces.deletedAt),
        larkAvailable(),
        eq(source.tokenHash, hash),
        link ? eq(workspaceInviteLinks.enabled, true) : eq(workspaceInvitations.status, "pending"),
        or(isNull(source.expiresAt), gt(source.expiresAt, now)),
      ),
    );
  return row;
}
