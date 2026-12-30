import type { Meta } from "@orpc/contract";
import {
  implement,
  ORPCError,
  os as plain,
  type Middleware,
  type ORPCErrorConstructorMap,
} from "@orpc/server";
import type { SQL } from "drizzle-orm";

import { workspacesContract, type WorkspaceErrorMap } from "../contract.ts";
import type { AccessRequestStoreRefusal } from "../infrastructure/access-request-store.ts";
import type { AccountInboxDeps } from "../infrastructure/inbox-types.ts";
import {
  createInvitationMembershipEffects,
  type InvitationStoreRefusal,
  type SendInvitationEmail,
  type SendWorkspaceInvitationPush,
} from "../infrastructure/invitation-store.ts";
import type {
  BuildWorkspaceJoinUrl,
  InviteLinkStoreRefusal,
} from "../infrastructure/invite-link-store.ts";
import type { MemberProfiles, MemberProfilesByEmails } from "../infrastructure/member-store.ts";
import { readWorkspaceRosterSnapshot } from "../infrastructure/roster-store.ts";
import type {
  SendWorkspaceTransferPush,
  TransferStoreRefusal,
} from "../infrastructure/transfer-store.ts";
import type {
  WorkspaceRefusal,
  WorkspacesDatabase,
  WriteContext,
} from "../infrastructure/workspace-queries.ts";
import type { WorkspaceEntitlement } from "./workspace-entitlement.ts";
import type { WorkspaceMembershipEffects } from "./workspace-membership-effects.ts";
import type { WorkspaceStorePort } from "./workspace-store-port.ts";

// Shared router context, middleware, and refusal mapping for every Workspace route module.
// Each route module builds its own `authed`/`writer` builders from the middleware exported here, so
// the oRPC contract stays the single source of procedure types.

export interface WorkspacesContext {
  grants: (workspaceId: string) => import("./grant-control.ts").WorkspaceGrantPort;
  db: WorkspacesDatabase;
  /** Account resolved from the Bearer session; undefined answers authenticated calls with `UNAUTHORIZED`. */
  accountId: string | undefined;
  entitlement: WorkspaceEntitlement;
  /** Names and emails of Accounts for member lists, served by the Accounts context. */
  memberProfiles: MemberProfiles;
  /** Account lookup by email for join-quota pre-check and `needsUpgrade` annotation on invitations. */
  memberProfilesByEmails?: MemberProfilesByEmails | undefined;
  /** Sends a Workspace invitation email through the Notifications context; injected by the API Worker. */
  sendInvitationEmail?: SendInvitationEmail | undefined;
  /** Sends a push notification for a verified-email Workspace invitation; injected by the API Worker (ADR-0052). */
  notifyInvitationPush?: SendWorkspaceInvitationPush | undefined;
  /** Sends a push notification for a Workspace ownership transfer request; injected by the API Worker (ADR-0052). */
  notifyTransferPush?: SendWorkspaceTransferPush | undefined;
  /** Builds a shareable `/join/<token>` URL for newly created or rotated Invite links; injected by the API Worker. */
  buildJoinUrl?: BuildWorkspaceJoinUrl | undefined;
  /** Transactional side effects and impact counts for membership departure and demotion. */
  membershipEffects?: WorkspaceMembershipEffects | undefined;
  /** In-process bridge to each Workspace's `WorkspaceStore` Durable Object for immediate roster/lifecycle pushes (ADR-0059). */
  workspaceStore?: WorkspaceStorePort | undefined;
  refreshMentionSummary?: AccountInboxDeps["refreshMentionSummary"];
  now: () => number;
  /** SQL predicate that is false while the Account is being deleted, so no Workspace write lands during deletion. */
  accountNotDeleting: (accountId: string) => SQL<boolean>;
}

export function sessionRequired(): Error {
  return new ORPCError("UNAUTHORIZED", { message: "session_required" });
}

/** Requires a signed-in Account for every route that uses it. */
export const requireAccount: Middleware<
  WorkspacesContext,
  { accountId: string },
  unknown,
  unknown,
  ORPCErrorConstructorMap<WorkspaceErrorMap>,
  Meta
> = plain.$context<WorkspacesContext>().middleware(({ context, next }) => {
  const { accountId } = context;
  if (!accountId) throw sessionRequired();
  return next({ context: { accountId } });
});

/** Writes ask the entitlement first, then run with one `WriteContext` (who, when, and the Account deletion guard). */
export const requireWrite: Middleware<
  WorkspacesContext & { accountId: string },
  { write: WriteContext },
  unknown,
  unknown,
  ORPCErrorConstructorMap<WorkspaceErrorMap>,
  Meta
> = implement(workspacesContract)
  .$context<WorkspacesContext & { accountId: string }>()
  .middleware(async ({ context, next, errors }) => {
    const { accountId } = context;
    if (!(await context.entitlement.allowsWrites(accountId))) throw errors.ENTITLEMENT_REQUIRED();
    return next({
      context: {
        write: {
          accountId,
          now: context.now(),
          accountNotDeleting: context.accountNotDeleting(accountId),
        },
      },
    });
  });

/** The one place a store refusal becomes a Workspace error. */
export function refusalError(
  refusal:
    | WorkspaceRefusal
    | InvitationStoreRefusal
    | InviteLinkStoreRefusal
    | AccessRequestStoreRefusal
    | TransferStoreRefusal,
  errors: ORPCErrorConstructorMap<WorkspaceErrorMap>,
): Error {
  switch (refusal.reason) {
    case "not_found":
      return errors.NOT_FOUND();
    case "owner_only":
      return errors.OWNER_ONLY();
    case "guest_read_only":
      return errors.GUEST_READ_ONLY();
    case "version_conflict":
      return errors.VERSION_CONFLICT({ data: refusal.latest });
    case "key_taken":
      return errors.WORKSPACE_KEY_TAKEN();
    case "limit_reached":
      return errors.WORKSPACE_LIMIT_REACHED();
    case "member_limit_reached":
      return errors.WORKSPACE_MEMBER_LIMIT_REACHED();
    case "join_limit_reached":
      return errors.JOIN_LIMIT_REACHED();
    case "restore_expired":
      return errors.RESTORE_EXPIRED();
    case "invitation_expired":
      return errors.INVITATION_EXPIRED();
    case "invitation_revoked":
      return errors.INVITATION_REVOKED();
    case "invitation_already_accepted":
      return errors.INVITATION_ALREADY_ACCEPTED();
    case "invitation_rate_limited":
      return errors.INVITATION_RATE_LIMITED();
    case "invitation_delivery_failed":
      return errors.INVITATION_DELIVERY_FAILED();
    case "invite_link_invalid":
      return errors.INVITE_LINK_INVALID();
    case "owner_cannot_leave":
      return errors.OWNER_CANNOT_LEAVE();
    case "owner_role_immutable":
      return errors.OWNER_ROLE_IMMUTABLE();
    case "invalid_reassign_target":
      return errors.INVALID_REASSIGN_TARGET();
    case "already_member":
      return errors.ALREADY_MEMBER();
    case "access_request_rate_limited":
      return errors.ACCESS_REQUEST_RATE_LIMITED();
    case "access_request_already_pending":
      return errors.ACCESS_REQUEST_ALREADY_PENDING();
    case "access_request_already_decided":
      return errors.ACCESS_REQUEST_ALREADY_DECIDED();
    case "invalid_transfer_target":
      return errors.INVALID_TRANSFER_TARGET();
    case "transfer_already_pending":
      return errors.TRANSFER_ALREADY_PENDING();
    case "transfer_not_pending":
      return errors.TRANSFER_NOT_PENDING();
    case "account_deleting":
      // The session belongs to an Account that is going away; answer as if it had already gone.
      return sessionRequired();
  }
}

export function settle<T>(
  result: { readonly ok: true; readonly workspace: T } | WorkspaceRefusal,
  errors: ORPCErrorConstructorMap<WorkspaceErrorMap>,
): T {
  if (result.ok) return result.workspace;
  throw refusalError(result, errors);
}

export const skipInvitationEmail: SendInvitationEmail = () => Promise.resolve("skipped");

export function effectsOf(context: WorkspacesContext): WorkspaceMembershipEffects {
  return context.membershipEffects ?? createInvitationMembershipEffects(context.now);
}

export async function syncStoreSnapshot(
  context: WorkspacesContext,
  workspaceId: string,
  action: "init" | "roster" | "deleted" | "restored",
): Promise<void> {
  if (!context.workspaceStore) return;
  const snapshot = await readWorkspaceRosterSnapshot(
    context.db,
    workspaceId,
    context.memberProfiles,
  );
  if (!snapshot) return;
  switch (action) {
    case "init":
      await context.workspaceStore.initWorkspace(snapshot);
      return;
    case "roster":
      await context.workspaceStore.pushRoster(snapshot);
      return;
    case "deleted":
      await context.workspaceStore.notifyWorkspaceDeleted(snapshot);
      return;
    case "restored":
      await context.workspaceStore.notifyWorkspaceRestored(snapshot);
      return;
  }
}
