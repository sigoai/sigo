import { z } from "zod";

import { workspaceColorSchema, type WorkspaceColor } from "../contract.ts";

// Wire-validated JSON payloads persisted in `account_notifications.payload` (ADR-0052, SIGO-586).
// Kept pure and separate so `member-admission`, `member-write-store`, and `inbox-store` share one schema without cycles.

export const invitationAcceptedPayloadSchema: z.ZodObject<{
  workspaceId: z.ZodString;
  workspaceName: z.ZodString;
  workspaceColor: typeof workspaceColorSchema;
  actorAccountId: z.ZodString;
  actorName: z.ZodString;
}> = z.object({
  workspaceId: z.string().min(1),
  workspaceName: z.string().min(1),
  workspaceColor: workspaceColorSchema,
  actorAccountId: z.string().min(1),
  actorName: z.string().min(1),
});

export const removedFromWorkspacePayloadSchema: z.ZodObject<{
  workspaceId: z.ZodString;
  workspaceName: z.ZodString;
  workspaceColor: typeof workspaceColorSchema;
  actorAccountId: z.ZodString;
}> = z.object({
  workspaceId: z.string().min(1),
  workspaceName: z.string().min(1),
  workspaceColor: workspaceColorSchema,
  actorAccountId: z.string().min(1),
});

export const accessRequestDecisionPayloadSchema: z.ZodObject<{
  workspaceId: z.ZodString;
  workspaceName: z.ZodString;
  workspaceColor: typeof workspaceColorSchema;
  actorAccountId: z.ZodString;
  actorName: z.ZodString;
}> = z.object({
  workspaceId: z.string().min(1),
  workspaceName: z.string().min(1),
  workspaceColor: workspaceColorSchema,
  actorAccountId: z.string().min(1),
  actorName: z.string().min(1),
});

export const transferDecisionPayloadSchema: z.ZodObject<{
  workspaceId: z.ZodString;
  workspaceName: z.ZodString;
  workspaceColor: typeof workspaceColorSchema;
  actorAccountId: z.ZodString;
  actorName: z.ZodString;
}> = z.object({
  workspaceId: z.string().min(1),
  workspaceName: z.string().min(1),
  workspaceColor: workspaceColorSchema,
  actorAccountId: z.string().min(1),
  actorName: z.string().min(1),
});

export interface InvitationAcceptedNotificationPayload {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly workspaceColor: WorkspaceColor;
  readonly actorAccountId: string;
  readonly actorName: string;
}

export interface RemovedFromWorkspaceNotificationPayload {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly workspaceColor: WorkspaceColor;
  readonly actorAccountId: string;
}

export interface AccessRequestDecisionNotificationPayload {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly workspaceColor: WorkspaceColor;
  readonly actorAccountId: string;
  readonly actorName: string;
}

export interface TransferDecisionNotificationPayload {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly workspaceColor: WorkspaceColor;
  readonly actorAccountId: string;
  readonly actorName: string;
}

export function serializeInvitationAcceptedPayload(
  payload: InvitationAcceptedNotificationPayload,
): string {
  return JSON.stringify(invitationAcceptedPayloadSchema.parse(payload));
}

export function serializeRemovedFromWorkspacePayload(
  payload: RemovedFromWorkspaceNotificationPayload,
): string {
  return JSON.stringify(removedFromWorkspacePayloadSchema.parse(payload));
}

export function serializeAccessRequestDecisionPayload(
  payload: AccessRequestDecisionNotificationPayload,
): string {
  return JSON.stringify(accessRequestDecisionPayloadSchema.parse(payload));
}

export function serializeTransferDecisionPayload(
  payload: TransferDecisionNotificationPayload,
): string {
  return JSON.stringify(transferDecisionPayloadSchema.parse(payload));
}
