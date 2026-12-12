import { OpenAPIHandler } from "@orpc/openapi/fetch";
import {
  implement,
  ORPCError,
  os as plain,
  type ORPCErrorConstructorMap,
  type Router,
} from "@orpc/server";
import type { SQL } from "drizzle-orm";

import {
  WORKSPACES_API_BASE_PATH,
  workspacesContract,
  type WorkspaceErrorMap,
  type WorkspacesContract,
} from "../contract.ts";
import {
  approveAccessRequest,
  createAccessRequest,
  declineAccessRequest,
  listPendingAccessRequests,
  readAccessRequestStatus,
  withdrawAccessRequest,
  type AccessRequestStoreRefusal,
} from "../infrastructure/access-request-store.ts";
import {
  listAccountWorkspaceInbox,
  markAccountNotificationRead,
} from "../infrastructure/inbox-store.ts";
import {
  acceptInvitation,
  checkInvitations,
  createInvitationMembershipEffects,
  createInvitations,
  declineInvitation,
  listPendingInvitations,
  previewInvitation,
  previewInvitationById,
  resendInvitation,
  revokeInvitation,
  type InvitationStoreRefusal,
  type SendInvitationEmail,
  type SendWorkspaceInvitationPush,
} from "../infrastructure/invitation-store.ts";
import {
  getWorkspaceInviteLink,
  joinByInviteLink,
  previewInviteLink,
  resetWorkspaceInviteLink,
  setWorkspaceInviteLink,
  type BuildWorkspaceJoinUrl,
  type InviteLinkStoreRefusal,
} from "../infrastructure/invite-link-store.ts";
import {
  listWorkspaceCollaborators,
  listWorkspaceMemberEvents,
  listWorkspaceMembers,
  readWorkspaceMemberImpact,
  type MemberProfiles,
  type MemberProfilesByEmails,
} from "../infrastructure/member-store.ts";
import {
  leaveWorkspace,
  removeWorkspaceMember,
  setWorkspaceMemberRole,
} from "../infrastructure/member-write-store.ts";
import { readWorkspaceRosterSnapshot } from "../infrastructure/roster-store.ts";
import {
  acceptWorkspaceTransfer,
  cancelWorkspaceTransfer,
  createWorkspaceTransfer,
  declineWorkspaceTransfer,
  getPendingWorkspaceTransfer,
  type SendWorkspaceTransferPush,
  type TransferStoreRefusal,
} from "../infrastructure/transfer-store.ts";
import {
  deleteWorkspace,
  listDeletedWorkspaces,
  restoreWorkspace,
} from "../infrastructure/workspace-deletion-store.ts";
import {
  findWorkspace,
  listWorkspaces,
  type WorkspaceRefusal,
  type WorkspacesDatabase,
} from "../infrastructure/workspace-queries.ts";
import { createWorkspace, updateWorkspace } from "../infrastructure/workspace-store.ts";
import type { WorkspaceEntitlement } from "./workspace-entitlement.ts";
import type { WorkspaceMembershipEffects } from "./workspace-membership-effects.ts";
import type { WorkspaceStorePort } from "./workspace-store-port.ts";
import { WORKSPACES_OPENAPI_PATH, workspacesOpenAPIDocument } from "./workspaces-openapi.ts";

// oRPC implementation of the Workspace contract (ADR-0044). The API Worker authenticates the Account, applies CORS and
// rate limits, and passes the result in; this module never imports the accounts context.

export interface WorkspacesContext {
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
  now: () => number;
  /** SQL predicate that is false while the Account is being deleted, so no Workspace write lands during deletion. */
  accountNotDeleting: (accountId: string) => SQL<boolean>;
}

const os = implement(workspacesContract).$context<WorkspacesContext>();

function sessionRequired() {
  return new ORPCError("UNAUTHORIZED", { message: "session_required" });
}

const requireAccount = plain.$context<WorkspacesContext>().middleware(({ context, next }) => {
  const { accountId } = context;
  if (!accountId) throw sessionRequired();
  return next({ context: { accountId } });
});

const authed = os.use(requireAccount);

/** Writes ask the entitlement first, then run with one `WriteContext` (who, when, and the Account deletion guard). */
const writer = authed.use(async ({ context, next, errors }) => {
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
function refusalError(
  refusal:
    | WorkspaceRefusal
    | InvitationStoreRefusal
    | InviteLinkStoreRefusal
    | AccessRequestStoreRefusal
    | TransferStoreRefusal,
  errors: ORPCErrorConstructorMap<WorkspaceErrorMap>,
) {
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

function settle<T>(
  result: { readonly ok: true; readonly workspace: T } | WorkspaceRefusal,
  errors: ORPCErrorConstructorMap<WorkspaceErrorMap>,
): T {
  if (result.ok) return result.workspace;
  throw refusalError(result, errors);
}

const skipInvitationEmail: SendInvitationEmail = () => Promise.resolve("skipped");

function effectsOf(context: WorkspacesContext): WorkspaceMembershipEffects {
  return context.membershipEffects ?? createInvitationMembershipEffects(context.now);
}

async function syncStoreSnapshot(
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

export const workspacesRouter: Router<WorkspacesContract, WorkspacesContext> = os.router({
  create: writer.create.handler(async ({ input, context, errors }) => {
    const workspace = settle(
      await createWorkspace(context.db, context.write, input, context.entitlement),
      errors,
    );
    await syncStoreSnapshot(context, workspace.id, "init");
    return workspace;
  }),
  list: authed.list.handler(({ context }) => listWorkspaces(context.db, context.accountId)),
  get: authed.get.handler(async ({ input, context, errors }) => {
    const workspace = await findWorkspace(context.db, context.accountId, input.id);
    if (!workspace) throw errors.NOT_FOUND();
    return workspace;
  }),
  update: writer.update.handler(async ({ input, context, errors }) => {
    const workspace = settle(await updateWorkspace(context.db, context.write, input), errors);
    if (input.key !== undefined) await syncStoreSnapshot(context, workspace.id, "roster");
    return workspace;
  }),
  delete: writer.delete.handler(async ({ input, context, errors }) => {
    const workspace = settle(await deleteWorkspace(context.db, context.write, input), errors);
    await syncStoreSnapshot(context, workspace.id, "deleted");
    return workspace;
  }),
  listDeleted: authed.listDeleted.handler(({ context }) =>
    listDeletedWorkspaces(context.db, context.accountId, context.now()),
  ),
  collaborators: authed.collaborators.handler(({ context }) =>
    listWorkspaceCollaborators(context.db, context.memberProfiles, context.accountId),
  ),
  restore: writer.restore.handler(async ({ input, context, errors }) => {
    const workspace = settle(
      await restoreWorkspace(context.db, context.write, input.id, context.entitlement),
      errors,
    );
    await syncStoreSnapshot(context, workspace.id, "restored");
    return workspace;
  }),
  // Leaving frees a join quota slot and is available to both Members and Guests regardless of write entitlement.
  leave: authed.leave.handler(async ({ input, context, errors }) => {
    const result = await leaveWorkspace(
      context.db,
      effectsOf(context),
      {
        accountId: context.accountId,
        now: context.now(),
        accountNotDeleting: context.accountNotDeleting(context.accountId),
      },
      input.id,
    );
    if (result.ok) {
      if (result.left) await syncStoreSnapshot(context, input.id, "roster");
      return { left: result.left };
    }
    throw refusalError(result, errors);
  }),
  members: {
    list: authed.members.list.handler(async ({ input, context, errors }) => {
      const members = await listWorkspaceMembers(
        context.db,
        context.memberProfiles,
        context.accountId,
        input.id,
        context.entitlement,
      );
      if (!members) throw errors.NOT_FOUND();
      return members;
    }),
    events: authed.members.events.handler(async ({ input, context, errors }) => {
      const result = await listWorkspaceMemberEvents(
        context.db,
        context.memberProfiles,
        context.accountId,
        input.id,
      );
      if (result.ok) return result.events;
      throw refusalError(result, errors);
    }),
    impact: authed.members.impact.handler(async ({ input, context, errors }) => {
      const result = await readWorkspaceMemberImpact(
        context.db,
        effectsOf(context),
        context.accountId,
        input.id,
        input.accountId,
      );
      if (result.ok) return result.impact;
      throw refusalError(result, errors);
    }),
    setRole: writer.members.setRole.handler(async ({ input, context, errors }) => {
      const result = await setWorkspaceMemberRole(
        context.db,
        context.memberProfiles,
        effectsOf(context),
        context.write,
        input,
        context.entitlement,
      );
      if (result.ok) {
        await syncStoreSnapshot(context, input.id, "roster");
        return result.member;
      }
      throw refusalError(result, errors);
    }),
    remove: writer.members.remove.handler(async ({ input, context, errors }) => {
      const result = await removeWorkspaceMember(
        context.db,
        effectsOf(context),
        context.write,
        input,
      );
      if (result.ok) {
        if (result.removed) await syncStoreSnapshot(context, input.id, "roster");
        return { removed: result.removed };
      }
      throw refusalError(result, errors);
    }),
  },
  invitations: {
    create: writer.invitations.create.handler(async ({ input, context, errors }) => {
      const result = await createInvitations(
        context.db,
        {
          memberProfiles: context.memberProfiles,
          memberProfilesByEmails: context.memberProfilesByEmails,
          sendInvitationEmail: context.sendInvitationEmail ?? skipInvitationEmail,
          notifyInvitationPush: context.notifyInvitationPush,
          entitlement: context.entitlement,
        },
        context.write,
        input,
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.output;
    }),
    check: authed.invitations.check.handler(async ({ input, context, errors }) => {
      const result = await checkInvitations(
        context.db,
        {
          memberProfilesByEmails: context.memberProfilesByEmails,
          entitlement: context.entitlement,
        },
        context.accountId,
        input,
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.output;
    }),
    list: authed.invitations.list.handler(async ({ input, context, errors }) => {
      const result = await listPendingInvitations(
        context.db,
        {
          memberProfiles: context.memberProfiles,
          memberProfilesByEmails: context.memberProfilesByEmails,
          entitlement: context.entitlement,
        },
        context.accountId,
        input.id,
        context.now(),
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.invitations;
    }),
    revoke: writer.invitations.revoke.handler(async ({ input, context, errors }) => {
      const result = await revokeInvitation(context.db, context.write, input);
      if (!result.ok) throw refusalError(result, errors);
      return result.revoked;
    }),
    resend: writer.invitations.resend.handler(async ({ input, context, errors }) => {
      const result = await resendInvitation(
        context.db,
        {
          memberProfiles: context.memberProfiles,
          memberProfilesByEmails: context.memberProfilesByEmails,
          sendInvitationEmail: context.sendInvitationEmail ?? skipInvitationEmail,
          notifyInvitationPush: context.notifyInvitationPush,
          entitlement: context.entitlement,
        },
        context.write,
        input,
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.invitation;
    }),
    // Public by secret token (no sign-in required, ADR-0052), or authenticated by invitationId for verified matching email.
    preview: os.invitations.preview.handler(async ({ input, context, errors }) => {
      if (input.token !== undefined) {
        return previewInvitation(
          context.db,
          { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
          input.token,
          context.accountId,
          context.now(),
        );
      }
      if (!context.accountId) throw sessionRequired();
      if (input.invitationId === undefined) throw errors.NOT_FOUND();
      const preview = await previewInvitationById(
        context.db,
        { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
        input.invitationId,
        context.accountId,
        context.now(),
      );
      if (!preview) throw errors.NOT_FOUND();
      return preview;
    }),
    accept: writer.invitations.accept.handler(async ({ input, context, errors }) => {
      const result = await acceptInvitation(
        context.db,
        { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
        context.write,
        input,
      );
      if (!result.ok) throw refusalError(result, errors);
      await syncStoreSnapshot(context, result.output.workspace.id, "roster");
      return result.output;
    }),
    decline: authed.invitations.decline.handler(async ({ input, context, errors }) => {
      const result = await declineInvitation(
        context.db,
        context.memberProfiles,
        {
          accountId: context.accountId,
          now: context.now(),
          accountNotDeleting: context.accountNotDeleting(context.accountId),
        },
        input,
      );
      if (!result.ok) throw refusalError(result, errors);
      return { declined: true as const };
    }),
  },
  inviteLink: {
    get: authed.inviteLink.get.handler(async ({ input, context, errors }) => {
      const result = await getWorkspaceInviteLink(
        context.db,
        context.accountId,
        input.id,
        context.now(),
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.link;
    }),
    set: writer.inviteLink.set.handler(async ({ input, context, errors }) => {
      const result = await setWorkspaceInviteLink(
        context.db,
        context.write,
        input,
        context.buildJoinUrl,
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.link;
    }),
    reset: writer.inviteLink.reset.handler(async ({ input, context, errors }) => {
      const result = await resetWorkspaceInviteLink(
        context.db,
        context.write,
        input.id,
        context.buildJoinUrl,
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.link;
    }),
    // Public by secret token (no sign-in required, ADR-0052).
    preview: os.inviteLink.preview.handler(({ input, context }) =>
      previewInviteLink(
        context.db,
        { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
        input.token,
        context.accountId,
        context.now(),
      ),
    ),
    join: writer.inviteLink.join.handler(async ({ input, context, errors }) => {
      const result = await joinByInviteLink(
        context.db,
        { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
        context.write,
        input.token,
      );
      if (!result.ok) throw refusalError(result, errors);
      await syncStoreSnapshot(context, result.output.workspace.id, "roster");
      return result.output;
    }),
  },
  accessRequests: {
    create: writer.accessRequests.create.handler(async ({ input, context, errors }) => {
      const result = await createAccessRequest(context.db, context.write, input);
      if (!result.ok) throw refusalError(result, errors);
      return result.output;
    }),
    status: authed.accessRequests.status.handler(({ input, context }) =>
      readAccessRequestStatus(context.db, context.accountId, input.target),
    ),
    withdraw: authed.accessRequests.withdraw.handler(async ({ input, context, errors }) => {
      const result = await withdrawAccessRequest(
        context.db,
        {
          accountId: context.accountId,
          now: context.now(),
          accountNotDeleting: context.accountNotDeleting(context.accountId),
        },
        input.requestId,
      );
      if (!result.ok) throw refusalError(result, errors);
      return { withdrawn: result.withdrawn };
    }),
    list: authed.accessRequests.list.handler(async ({ input, context, errors }) => {
      const result = await listPendingAccessRequests(
        context.db,
        context.memberProfiles,
        context.accountId,
        input.id,
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.requests;
    }),
    approve: writer.accessRequests.approve.handler(async ({ input, context, errors }) => {
      const result = await approveAccessRequest(
        context.db,
        {
          memberProfiles: context.memberProfiles,
          entitlement: context.entitlement,
          accountNotDeleting: context.accountNotDeleting,
        },
        context.write,
        input,
      );
      if (!result.ok) throw refusalError(result, errors);
      await syncStoreSnapshot(context, input.id, "roster");
      return result.output;
    }),
    decline: writer.accessRequests.decline.handler(async ({ input, context, errors }) => {
      const result = await declineAccessRequest(
        context.db,
        context.memberProfiles,
        context.write,
        input,
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.output;
    }),
  },
  inbox: {
    list: authed.inbox.list.handler(({ context }) =>
      listAccountWorkspaceInbox(
        context.db,
        { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
        context.accountId,
        context.now(),
      ),
    ),
    markNotificationRead: authed.inbox.markNotificationRead.handler(
      async ({ input, context, errors }) => {
        const result = await markAccountNotificationRead(
          context.db,
          context.accountId,
          input.notificationId,
          context.now(),
        );
        if (result.ok) return result.output;
        throw errors.NOT_FOUND();
      },
    ),
  },
  transfer: {
    get: authed.transfer.get.handler(async ({ input, context, errors }) => {
      const result = await getPendingWorkspaceTransfer(
        context.db,
        context.memberProfiles,
        context.accountId,
        input.id,
      );
      if (result.ok) return result.transfer;
      throw refusalError(result, errors);
    }),
    create: writer.transfer.create.handler(async ({ input, context, errors }) => {
      const result = await createWorkspaceTransfer(
        context.db,
        context.memberProfiles,
        context.write,
        input,
        context.notifyTransferPush,
      );
      if (result.ok) return result.transfer;
      throw refusalError(result, errors);
    }),
    cancel: writer.transfer.cancel.handler(async ({ input, context, errors }) => {
      const result = await cancelWorkspaceTransfer(context.db, context.write, input.id);
      if (result.ok) return { canceled: result.canceled };
      throw refusalError(result, errors);
    }),
    accept: writer.transfer.accept.handler(async ({ input, context, errors }) => {
      const result = await acceptWorkspaceTransfer(
        context.db,
        { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
        context.write,
        input,
      );
      if (result.ok) {
        await syncStoreSnapshot(context, result.workspace.id, "roster");
        return { workspace: result.workspace };
      }
      throw refusalError(result, errors);
    }),
    // Declining a transfer is always available to the designated recipient regardless of write entitlement.
    decline: authed.transfer.decline.handler(async ({ input, context, errors }) => {
      const result = await declineWorkspaceTransfer(
        context.db,
        context.memberProfiles,
        {
          accountId: context.accountId,
          now: context.now(),
          accountNotDeleting: context.accountNotDeleting(context.accountId),
        },
        input,
      );
      if (result.ok) return { declined: true as const };
      throw refusalError(result, errors);
    }),
  },
});

const handler = new OpenAPIHandler(workspacesRouter);

// The OpenAPI document is not part of the client contract; it is served by its own handler, tried first so the static
// path wins over `GET /workspaces/{id}`.
const documentHandler = new OpenAPIHandler({
  openapi: plain
    .$context<WorkspacesContext>()
    .use(requireAccount)
    .route({ method: "GET", path: WORKSPACES_OPENAPI_PATH })
    .handler(() => workspacesOpenAPIDocument()),
});

/** Serves one Workspace API request, or returns undefined when no Workspace route matches so the caller can answer 404. */
export async function handleWorkspacesRequest(
  request: Request,
  context: WorkspacesContext,
): Promise<Response | undefined> {
  const options = { prefix: WORKSPACES_API_BASE_PATH, context } as const;
  const document = await documentHandler.handle(request, options);
  if (document.matched) return document.response;
  const { matched, response } = await handler.handle(request, options);
  return matched ? response : undefined;
}
