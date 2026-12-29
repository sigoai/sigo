import type { WorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import type { MemberProfiles } from "./member-store.ts";

// Shared Inbox shapes: the Account profile lookup and entitlement ports every Inbox query depends on.

export interface AccountInboxDeps {
  readonly refreshMentionSummary?:
    | ((workspaceId: string, accountId: string) => Promise<void>)
    | undefined;
  readonly memberProfiles: MemberProfiles;
  readonly entitlement: WorkspaceEntitlement;
}

export interface CallerProfile {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly emailVerified: boolean;
}
