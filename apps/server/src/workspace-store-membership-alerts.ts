import { readAccountProfiles } from "@sigo/accounts/server";
import { sendMembershipAlert } from "@sigo/notifications/gateway";
import { workspaceMembershipAlerts } from "@sigo/workspaces/schema";
import {
  deliverMembershipAlerts,
  type WorkspaceContentModule,
  type WorkspaceHookContext,
} from "@sigo/workspaces/server";
import { lte } from "drizzle-orm";

import type { ApiEnv } from "./api.ts";
import { openDatabase, type Database } from "./database.ts";
import { activeStore } from "./workspace-admission.ts";
import type { WorkspaceStoreBindings } from "./workspace-store-wiring.ts";

export const MEMBERSHIP_ALARM = "members:alerts";

/** D1 commits precede the DO wake-up. Recover pending sends if the Worker stopped between them. */
export async function recoverMembershipAlerts(db: Database, env: ApiEnv, now: number) {
  const rows = await db
    .selectDistinct({ workspaceId: workspaceMembershipAlerts.workspaceId })
    .from(workspaceMembershipAlerts)
    .where(lte(workspaceMembershipAlerts.due, now));
  for (const { workspaceId } of rows) {
    await activeStore(env.WORKSPACE_STORE, env.WORKSPACE_GRANTS, workspaceId)
      .then((store) => store.wakeMembershipAlerts(workspaceId))
      .catch(() => undefined);
  }
}

const wake = (ctx: WorkspaceHookContext) => ctx.scheduleAlarm(MEMBERSHIP_ALARM, ctx.now);

export function membershipAlertModule(
  env: Omit<WorkspaceStoreBindings, "WORKSPACE_GRANTS">,
): WorkspaceContentModule {
  return {
    name: "membership-alerts",
    hooks: {
      onMemberJoined: wake,
      onMemberRemoved: wake,
      onMemberRoleChanged: wake,
      onWorkspaceDeleted: wake,
    },
    async onAlarm(ctx, dueOwners) {
      if (!dueOwners.has(MEMBERSHIP_ALARM)) return;
      const service = env.SIGO_SERVICE_ORIGIN;
      if (!service) return;
      const db = openDatabase(env.DB);
      // Preserve a wake-up across the provider call and re-check D1 on every try.
      const backup = ctx.now + 30_000;
      await ctx.scheduleAlarm(MEMBERSHIP_ALARM, backup);
      const next = await deliverMembershipAlerts(
        db,
        (ids) => readAccountProfiles(db, ids),
        ctx.workspaceId,
        ctx.now,
        async (row, item) => {
          const workspaceName = item?.workspace.name ?? "Sigo";
          const target = { service, workspaceId: row.workspaceId, workspaceName };
          const invitation = row.kind === "invitation";
          const membership = invitation
            ? { ...target, kind: "workspace_invitation" as const, invitationId: row.id }
            : { ...target, kind: "workspace_transfer" as const, transferId: row.id };
          const text =
            item?.kind === "invitation"
              ? `${item.inviterName} invited you to join ${workspaceName} as a ${item.role === "guest" ? "Guest" : "Member"}`
              : item
                ? `${item.fromName} wants you to own ${workspaceName}`
                : "";
          await sendMembershipAlert(
            { db, expoAccessToken: env.EXPO_ACCESS_TOKEN },
            {
              accountId: row.accountId,
              membership,
              revision: row.revision,
              state: item ? "blocked" : "handled",
              title: workspaceName,
              text,
            },
          );
        },
      );
      await ctx.runSystemTransaction((system) => {
        // A membership action during delivery has already asked for another check.
        const scheduled = system.tx.get(
          "SELECT scheduled_at FROM ws_alarms WHERE owner=?",
          MEMBERSHIP_ALARM,
        );
        if (scheduled?.scheduled_at !== backup) return;
        if (next === null) system.cancelAlarm(MEMBERSHIP_ALARM);
        else system.scheduleAlarm(MEMBERSHIP_ALARM, next);
      });
    },
  };
}
