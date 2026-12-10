import { z } from "zod";

import { spaceColorSchema, type SpaceColor } from "../contract.ts";

// Wire-validated JSON payloads persisted in `account_notifications.payload` (ADR-0052, SIGO-586).
// Kept pure and separate so `member-admission`, `member-write-store`, and `inbox-store` share one schema without cycles.

export const invitationAcceptedPayloadSchema: z.ZodObject<{
  spaceId: z.ZodString;
  spaceName: z.ZodString;
  spaceColor: typeof spaceColorSchema;
  actorAccountId: z.ZodString;
  actorName: z.ZodString;
}> = z.object({
  spaceId: z.string().min(1),
  spaceName: z.string().min(1),
  spaceColor: spaceColorSchema,
  actorAccountId: z.string().min(1),
  actorName: z.string().min(1),
});

export const removedFromSpacePayloadSchema: z.ZodObject<{
  spaceId: z.ZodString;
  spaceName: z.ZodString;
  spaceColor: typeof spaceColorSchema;
  actorAccountId: z.ZodString;
}> = z.object({
  spaceId: z.string().min(1),
  spaceName: z.string().min(1),
  spaceColor: spaceColorSchema,
  actorAccountId: z.string().min(1),
});

export const accessRequestDecisionPayloadSchema: z.ZodObject<{
  spaceId: z.ZodString;
  spaceName: z.ZodString;
  spaceColor: typeof spaceColorSchema;
  actorAccountId: z.ZodString;
  actorName: z.ZodString;
}> = z.object({
  spaceId: z.string().min(1),
  spaceName: z.string().min(1),
  spaceColor: spaceColorSchema,
  actorAccountId: z.string().min(1),
  actorName: z.string().min(1),
});

export const transferDecisionPayloadSchema: z.ZodObject<{
  spaceId: z.ZodString;
  spaceName: z.ZodString;
  spaceColor: typeof spaceColorSchema;
  actorAccountId: z.ZodString;
  actorName: z.ZodString;
}> = z.object({
  spaceId: z.string().min(1),
  spaceName: z.string().min(1),
  spaceColor: spaceColorSchema,
  actorAccountId: z.string().min(1),
  actorName: z.string().min(1),
});

export interface InvitationAcceptedNotificationPayload {
  readonly spaceId: string;
  readonly spaceName: string;
  readonly spaceColor: SpaceColor;
  readonly actorAccountId: string;
  readonly actorName: string;
}

export interface RemovedFromSpaceNotificationPayload {
  readonly spaceId: string;
  readonly spaceName: string;
  readonly spaceColor: SpaceColor;
  readonly actorAccountId: string;
}

export interface AccessRequestDecisionNotificationPayload {
  readonly spaceId: string;
  readonly spaceName: string;
  readonly spaceColor: SpaceColor;
  readonly actorAccountId: string;
  readonly actorName: string;
}

export interface TransferDecisionNotificationPayload {
  readonly spaceId: string;
  readonly spaceName: string;
  readonly spaceColor: SpaceColor;
  readonly actorAccountId: string;
  readonly actorName: string;
}

export function serializeInvitationAcceptedPayload(
  payload: InvitationAcceptedNotificationPayload,
): string {
  return JSON.stringify(invitationAcceptedPayloadSchema.parse(payload));
}

export function serializeRemovedFromSpacePayload(
  payload: RemovedFromSpaceNotificationPayload,
): string {
  return JSON.stringify(removedFromSpacePayloadSchema.parse(payload));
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
