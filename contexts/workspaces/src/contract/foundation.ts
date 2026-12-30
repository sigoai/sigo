import { z } from "zod";

// Shared Workspace contract primitives: route prefixes, operational limits, roles, and Invite link
// token helpers used by every Workspace shape.

/** API version base path the contract routes are relative to (`/v1` + `/workspaces/...`); not the Workspace path itself. */
export const WORKSPACES_API_BASE_PATH = "/v1";
/** Path every Workspace route starts with (after the prefix). */
export const WORKSPACES_PATH = "/v1/workspaces";

/** Live (not deleted) Workspaces one Owner may have at once. */
export const MAX_WORKSPACES_PER_OWNER = 100;
/** Days a deleted Workspace can be restored before the purge removes it. */
export const WORKSPACE_RESTORE_DAYS = 7;
/** The restore window in milliseconds. */
export const WORKSPACE_RESTORE_WINDOW_MS: number = WORKSPACE_RESTORE_DAYS * 24 * 60 * 60 * 1000;
/** Days a Workspace invitation stays valid before expiring (derived from `expires_at`, ADR-0052). */
export const INVITATION_TTL_DAYS = 7;
/** Invitation lifetime in milliseconds. */
export const INVITATION_TTL_MS: number = INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000;
/** Operational abuse cap: maximum active people (Owner, Members, and Guests combined) in one Workspace (ADR-0052). */
export const MAX_MEMBERS_PER_WORKSPACE = 200;
/** Operational abuse cap: maximum invitations one Account may send in a rolling 24-hour window (ADR-0052). */
export const MAX_INVITATIONS_PER_ACCOUNT_PER_DAY = 50;
/** Rolling window for the per-Account daily invitation cap in milliseconds. */
export const INVITATION_DAY_WINDOW_MS: number = 24 * 60 * 60 * 1000;
/** Prefix distinguishing reusable Invite link tokens from single-use email invitation tokens on `/join/<token>`. */
export const INVITE_LINK_TOKEN_PREFIX = "lnk_";
/** Preset lifetimes for a Workspace's reusable Invite link (ADR-0052, decision 0105). */
export const INVITE_LINK_EXPIRY_OPTIONS = ["never", "1d", "7d", "30d"] as const;
/** True when `token` carries the Invite link prefix (`lnk_`). */
export function isInviteLinkToken(token: string): boolean {
  return token.startsWith(INVITE_LINK_TOKEN_PREFIX);
}
/** Cooldown between Access requests from the same Account to the same Workspace (ADR-0052: 24 hours). */
export const ACCESS_REQUEST_COOLDOWN_MS: number = 24 * 60 * 60 * 1000;
/** Maximum length of the optional note attached to an Access request. */
export const ACCESS_REQUEST_MESSAGE_MAX_LENGTH = 500;

/** Workspace key: 2-5 uppercase ASCII letters, shown as the Task number prefix. */
export const workspaceKeySchema: z.ZodString = z.string().regex(/^[A-Z]{2,5}$/);
export const workspaceRoleSchema: z.ZodEnum<{ owner: "owner"; member: "member"; guest: "guest" }> =
  z.enum(["owner", "member", "guest"]);
/** Roles that can be assigned when inviting or admitting someone to a Workspace (never Owner). */
export const workspaceInviteRoleSchema: z.ZodEnum<{ member: "member"; guest: "guest" }> = z.enum([
  "member",
  "guest",
]);
/** How a person joined a Workspace (ADR-0052): created it, or via an invitation, the Invite link, an Access request, a transfer, or automatic joining with Lark. */
export const workspaceMemberViaSchema: z.ZodEnum<{
  created: "created";
  invitation: "invitation";
  link: "link";
  request: "request";
  transfer: "transfer";
  lark: "lark";
}> = z.enum(["created", "invitation", "link", "request", "transfer", "lark"]);
export const workspaceIdSchema: z.ZodString = z.string().min(1).max(64);
export const accountIdSchema: z.ZodString = z.string().min(1).max(128);
/** Non-owner Workspace roles that the Owner can assign via `members.setRole` (ADR-0052). */
export const assignableWorkspaceRoleSchema: z.ZodEnum<{ member: "member"; guest: "guest" }> =
  z.enum(["member", "guest"]);
/** Account plan tiers recognized by Workspace entitlement checks (ADR-0052). */
export const workspacePlanTierSchema: z.ZodEnum<{ free: "free"; pro: "pro"; max: "max" }> = z.enum([
  "free",
  "pro",
  "max",
]);

export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;
export type WorkspaceInviteRole = z.infer<typeof workspaceInviteRoleSchema>;
export type AssignableWorkspaceRole = z.infer<typeof assignableWorkspaceRoleSchema>;
export type WorkspaceMemberVia = z.infer<typeof workspaceMemberViaSchema>;
export type WorkspacePlanTier = z.infer<typeof workspacePlanTierSchema>;

/** True when `pathname` belongs to the Workspace API (the API Worker mounts the oRPC handler only for these). */
export function isWorkspacesPath(pathname: string): boolean {
  return pathname === WORKSPACES_PATH || pathname.startsWith(`${WORKSPACES_PATH}/`);
}
