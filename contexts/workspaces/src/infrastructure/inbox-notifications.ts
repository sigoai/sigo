import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { accountNotificationSchema, type AccountNotification } from "../contract.ts";
import {
  accessRequestDecisionPayloadSchema,
  invitationAcceptedPayloadSchema,
  removedFromWorkspacePayloadSchema,
  transferDecisionPayloadSchema,
  type AccessRequestDecisionNotificationPayload,
  type InvitationAcceptedNotificationPayload,
  type RemovedFromWorkspaceNotificationPayload,
  type TransferDecisionNotificationPayload,
} from "../domain/account-notification-payload.ts";
import type { MemberProfiles } from "./member-store.ts";
import { accountNotifications } from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

// Informational account notifications: unread rows read from `account_notifications`, validated by
// kind so a stale payload never reaches a client.

const UNREAD_NOTIFICATIONS_LIMIT = 50;

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export async function listUnreadNotifications(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
): Promise<AccountNotification[]> {
  const rows = await db
    .select({
      id: accountNotifications.id,
      kind: accountNotifications.kind,
      payload: accountNotifications.payload,
      createdAt: accountNotifications.createdAt,
    })
    .from(accountNotifications)
    .where(and(eq(accountNotifications.accountId, accountId), isNull(accountNotifications.readAt)))
    .orderBy(desc(accountNotifications.createdAt), desc(accountNotifications.id))
    .limit(UNREAD_NOTIFICATIONS_LIMIT);

  if (rows.length === 0) return [];

  type ParsedRow =
    | {
        readonly id: string;
        readonly kind: "explainer_public_removed";
        readonly payload: { readonly explainerId: string };
        readonly createdAt: number;
      }
    | {
        readonly id: string;
        readonly kind: "invitation_accepted" | "member_paused";
        readonly payload: InvitationAcceptedNotificationPayload;
        readonly createdAt: number;
      }
    | {
        readonly id: string;
        readonly kind: "removed_from_workspace";
        readonly payload: RemovedFromWorkspaceNotificationPayload;
        readonly createdAt: number;
      }
    | {
        readonly id: string;
        readonly kind: "access_request_approved" | "access_request_declined";
        readonly payload: AccessRequestDecisionNotificationPayload;
        readonly createdAt: number;
      }
    | {
        readonly id: string;
        readonly kind: "transfer_accepted" | "transfer_declined";
        readonly payload: TransferDecisionNotificationPayload;
        readonly createdAt: number;
      };

  const parsedRows: ParsedRow[] = [];
  const actorIds = new Set<string>();

  for (const row of rows) {
    const raw = parseJson(row.payload);
    if (row.kind === "explainer_public_removed") {
      const parsed = z.object({ explainerId: z.uuid() }).safeParse(raw);
      if (!parsed.success) continue;
      parsedRows.push({
        id: row.id,
        kind: row.kind,
        payload: parsed.data,
        createdAt: row.createdAt,
      });
    } else if (row.kind === "invitation_accepted" || row.kind === "member_paused") {
      const parsed = invitationAcceptedPayloadSchema.safeParse(raw);
      if (!parsed.success) continue;
      actorIds.add(parsed.data.actorAccountId);
      parsedRows.push({
        id: row.id,
        kind: row.kind,
        payload: parsed.data,
        createdAt: row.createdAt,
      });
    } else if (row.kind === "removed_from_workspace") {
      const parsed = removedFromWorkspacePayloadSchema.safeParse(raw);
      if (!parsed.success) continue;
      parsedRows.push({
        id: row.id,
        kind: "removed_from_workspace",
        payload: parsed.data,
        createdAt: row.createdAt,
      });
    } else if (row.kind === "access_request_approved" || row.kind === "access_request_declined") {
      const parsed = accessRequestDecisionPayloadSchema.safeParse(raw);
      if (!parsed.success) continue;
      actorIds.add(parsed.data.actorAccountId);
      parsedRows.push({
        id: row.id,
        kind: row.kind,
        payload: parsed.data,
        createdAt: row.createdAt,
      });
    } else if (row.kind === "transfer_accepted" || row.kind === "transfer_declined") {
      const parsed = transferDecisionPayloadSchema.safeParse(raw);
      if (!parsed.success) continue;
      actorIds.add(parsed.data.actorAccountId);
      parsedRows.push({
        id: row.id,
        kind: row.kind,
        payload: parsed.data,
        createdAt: row.createdAt,
      });
    }
  }

  const actorNames =
    actorIds.size > 0
      ? new Map((await profiles([...actorIds])).map((profile) => [profile.id, profile.name]))
      : new Map<string, string>();

  return parsedRows.map((row) => {
    if (row.kind === "explainer_public_removed") {
      return accountNotificationSchema.parse({
        id: row.id,
        kind: row.kind,
        explainerId: row.payload.explainerId,
        createdAt: row.createdAt,
      });
    }
    if (row.kind === "invitation_accepted" || row.kind === "member_paused") {
      return accountNotificationSchema.parse({
        id: row.id,
        kind: row.kind,
        workspace: {
          id: row.payload.workspaceId,
          name: row.payload.workspaceName,
          color: row.payload.workspaceColor,
        },
        actorName: actorNames.get(row.payload.actorAccountId) ?? row.payload.actorName,
        createdAt: row.createdAt,
      });
    }
    if (
      row.kind === "access_request_approved" ||
      row.kind === "access_request_declined" ||
      row.kind === "transfer_accepted" ||
      row.kind === "transfer_declined"
    ) {
      return accountNotificationSchema.parse({
        id: row.id,
        kind: row.kind,
        workspace: {
          id: row.payload.workspaceId,
          name: row.payload.workspaceName,
          color: row.payload.workspaceColor,
        },
        actorName: actorNames.get(row.payload.actorAccountId) ?? row.payload.actorName,
        createdAt: row.createdAt,
      });
    }
    return accountNotificationSchema.parse({
      id: row.id,
      kind: "removed_from_workspace",
      workspace: {
        id: row.payload.workspaceId,
        name: row.payload.workspaceName,
        color: row.payload.workspaceColor,
      },
      createdAt: row.createdAt,
    });
  });
}
