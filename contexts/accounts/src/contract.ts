import { z } from "zod";

/** Mount path for better-auth; OAuth callbacks live at `${ACCOUNT_AUTH_PATH}/callback/<provider>`. */
export const ACCOUNT_AUTH_PATH = "/api/auth";

export * from "./contract/desktop-sign-in.ts";
export * from "./contract/cli-sign-in.ts";
export * from "./contract/desktop-sign-in-request.ts";
export * from "./contract/personal-access-token-api.ts";
export * from "./contract/service-metadata.ts";
export * from "./contract/sign-in.ts";
export * from "./contract/lark.ts";
export * from "./contract/sign-in-methods.ts";
// ---- Personal access tokens (ADR-0050): format helpers plus the management API wire shapes. ----
export * from "./personal-access-token.ts";

export { officialWebOriginForService } from "./official-web-origin.ts";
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

/** 401 code on `/api/auth/*` when an Account JWT is malformed, expired, unsigned, wrong-typed, or belongs to a deleted account. */
export const INVALID_ACCOUNT_TOKEN_CODE = "INVALID_ACCOUNT_TOKEN";
/** 403 code on `/api/auth/*` when a valid Account JWT calls an endpoint outside its allowlist (ADR-0087 §5). */
export const ACCOUNT_JWT_FORBIDDEN_CODE = "ACCOUNT_JWT_FORBIDDEN";

export {
  ACCOUNT_SESSIONS_PATH,
  accountSessionIdSchema,
  accountSessionMetadataListSchema,
} from "./contract/session-management.ts";
