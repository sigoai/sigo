import { z } from "zod";

// ---- Account-level Workspace push notifications (ADR-0052, SIGO-593) ----
// Sent by the API Worker through the existing Expo Push channel for verified-email Workspace invitations and
// ownership transfer requests. Never carries secret join tokens; tapping opens IOSWorkspaceJoin or Inbox.

export const workspaceInvitationPushPayloadSchema: z.ZodObject<{
  kind: z.ZodLiteral<"workspace_invitation">;
  service: z.ZodString;
  workspaceId: z.ZodString;
  workspaceName: z.ZodString;
  invitationId: z.ZodString;
}> = z.object({
  kind: z.literal("workspace_invitation"),
  service: z.string().min(1),
  workspaceId: z.string().min(1),
  workspaceName: z.string().min(1),
  invitationId: z.string().min(1),
});

export const workspaceTransferPushPayloadSchema: z.ZodObject<{
  kind: z.ZodLiteral<"workspace_transfer">;
  service: z.ZodString;
  workspaceId: z.ZodString;
  workspaceName: z.ZodString;
  transferId: z.ZodString;
}> = z.object({
  kind: z.literal("workspace_transfer"),
  service: z.string().min(1),
  workspaceId: z.string().min(1),
  workspaceName: z.string().min(1),
  transferId: z.string().min(1),
});

export const workspacePushPayloadSchema: z.ZodDiscriminatedUnion<
  [typeof workspaceInvitationPushPayloadSchema, typeof workspaceTransferPushPayloadSchema]
> = z.discriminatedUnion("kind", [
  workspaceInvitationPushPayloadSchema,
  workspaceTransferPushPayloadSchema,
]);
export type WorkspacePushPayload = z.infer<typeof workspacePushPayloadSchema>;

/** Locate a Workspace push payload in an OS notification payload (`data`, `body`, `dataString`, or JSON string). */
export function findWorkspacePushPayload(
  payload: unknown,
  depth = 0,
): WorkspacePushPayload | undefined {
  let value = payload;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  const parsed = workspacePushPayloadSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  if (depth > 2 || typeof value !== "object" || value === null) return undefined;
  for (const field of ["data", "body", "dataString"]) {
    if (field in value) {
      const found = findWorkspacePushPayload(Reflect.get(value, field), depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}
