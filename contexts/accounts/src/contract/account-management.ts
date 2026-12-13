import { z } from "zod";

/**
 * Account deletion (`POST ${ACCOUNT_AUTH_PATH}/delete-user`) is rejected with HTTP 409 and this code when the Account
 * still owns live Workspaces with other active members (ADR-0052). Each listed Workspace must be transferred (and accepted) or
 * deleted before the Account can be deleted.
 */
export const OWNED_WORKSPACES_REQUIRE_ACTION_CODE = "OWNED_WORKSPACES_REQUIRE_ACTION";

export const accountDeletionPendingTransferSchema: z.ZodObject<{
  id: z.ZodString;
  toAccountId: z.ZodString;
  toName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: z.string(),
  toAccountId: z.string(),
  toName: z.string(),
  createdAt: z.number().int(),
});
export type AccountDeletionPendingTransfer = z.infer<typeof accountDeletionPendingTransferSchema>;

export const accountDeletionBlockingWorkspaceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  key: z.ZodString;
  color: z.ZodString;
  version: z.ZodNumber;
  memberCount: z.ZodNumber;
  pendingTransfer: z.ZodNullable<typeof accountDeletionPendingTransferSchema>;
}> = z.object({
  id: z.string(),
  name: z.string(),
  key: z.string(),
  color: z.string(),
  version: z.number().int().positive(),
  memberCount: z.number().int().min(2),
  pendingTransfer: accountDeletionPendingTransferSchema.nullable(),
});
export type AccountDeletionBlockingWorkspace = z.infer<
  typeof accountDeletionBlockingWorkspaceSchema
>;

export const ownedWorkspacesRequireActionErrorSchema: z.ZodObject<{
  code: z.ZodLiteral<typeof OWNED_WORKSPACES_REQUIRE_ACTION_CODE>;
  workspaces: z.ZodArray<typeof accountDeletionBlockingWorkspaceSchema>;
}> = z.object({
  code: z.literal(OWNED_WORKSPACES_REQUIRE_ACTION_CODE),
  workspaces: z.array(accountDeletionBlockingWorkspaceSchema).min(1),
});
export type OwnedWorkspacesRequireActionErrorBody = z.infer<
  typeof ownedWorkspacesRequireActionErrorSchema
>;

/** `GET /api/auth/token` (Bearer session): signs an account JWT (15 min) that Relay checks to admit browser tunnels. */
export const accountTokenSchema: z.ZodObject<{ token: z.ZodString }> = z.object({
  token: z.string().max(4096),
});
