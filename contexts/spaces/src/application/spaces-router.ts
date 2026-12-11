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
  SPACES_API_BASE_PATH,
  spacesContract,
  type SpaceErrorMap,
  type SpacesContract,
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
  listAccountSpaceInbox,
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
  type SendSpaceInvitationPush,
} from "../infrastructure/invitation-store.ts";
import {
  getSpaceInviteLink,
  joinByInviteLink,
  previewInviteLink,
  resetSpaceInviteLink,
  setSpaceInviteLink,
  type BuildSpaceJoinUrl,
  type InviteLinkStoreRefusal,
} from "../infrastructure/invite-link-store.ts";
import {
  listSpaceCollaborators,
  listSpaceMemberEvents,
  listSpaceMembers,
  readSpaceMemberImpact,
  type MemberProfiles,
  type MemberProfilesByEmails,
} from "../infrastructure/member-store.ts";
import {
  leaveSpace,
  removeSpaceMember,
  setSpaceMemberRole,
} from "../infrastructure/member-write-store.ts";
import {
  deleteSpace,
  listDeletedSpaces,
  restoreSpace,
} from "../infrastructure/space-deletion-store.ts";
import {
  findSpace,
  listSpaces,
  type SpaceRefusal,
  type SpacesDatabase,
} from "../infrastructure/space-queries.ts";
import { createSpace, updateSpace } from "../infrastructure/space-store.ts";
import {
  acceptSpaceTransfer,
  cancelSpaceTransfer,
  createSpaceTransfer,
  declineSpaceTransfer,
  getPendingSpaceTransfer,
  type SendSpaceTransferPush,
  type TransferStoreRefusal,
} from "../infrastructure/transfer-store.ts";
import type { SpaceEntitlement } from "./space-entitlement.ts";
import type { SpaceMembershipEffects } from "./space-membership-effects.ts";
import { SPACES_OPENAPI_PATH, spacesOpenAPIDocument } from "./spaces-openapi.ts";

// oRPC implementation of the Space contract (ADR-0044). The API Worker authenticates the Account, applies CORS and
// rate limits, and passes the result in; this module never imports the accounts context.

export interface SpacesContext {
  db: SpacesDatabase;
  /** Account resolved from the Bearer session; undefined answers authenticated calls with `UNAUTHORIZED`. */
  accountId: string | undefined;
  entitlement: SpaceEntitlement;
  /** Names and emails of Accounts for member lists, served by the Accounts context. */
  memberProfiles: MemberProfiles;
  /** Account lookup by email for join-quota pre-check and `needsUpgrade` annotation on invitations. */
  memberProfilesByEmails?: MemberProfilesByEmails | undefined;
  /** Sends a Space invitation email through the Notifications context; injected by the API Worker. */
  sendInvitationEmail?: SendInvitationEmail | undefined;
  /** Sends a push notification for a verified-email Space invitation; injected by the API Worker (ADR-0052). */
  notifyInvitationPush?: SendSpaceInvitationPush | undefined;
  /** Sends a push notification for a Space ownership transfer request; injected by the API Worker (ADR-0052). */
  notifyTransferPush?: SendSpaceTransferPush | undefined;
  /** Builds a shareable `/join/<token>` URL for newly created or rotated Invite links; injected by the API Worker. */
  buildJoinUrl?: BuildSpaceJoinUrl | undefined;
  /** Transactional side effects and impact counts for membership departure and demotion. */
  membershipEffects?: SpaceMembershipEffects | undefined;
  now: () => number;
  /** SQL predicate that is false while the Account is being deleted, so no Space write lands during deletion. */
  accountNotDeleting: (accountId: string) => SQL<boolean>;
}

const os = implement(spacesContract).$context<SpacesContext>();

function sessionRequired() {
  return new ORPCError("UNAUTHORIZED", { message: "session_required" });
}

const requireAccount = plain.$context<SpacesContext>().middleware(({ context, next }) => {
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

/** The one place a store refusal becomes a Space error. */
function refusalError(
  refusal:
    | SpaceRefusal
    | InvitationStoreRefusal
    | InviteLinkStoreRefusal
    | AccessRequestStoreRefusal
    | TransferStoreRefusal,
  errors: ORPCErrorConstructorMap<SpaceErrorMap>,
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
      return errors.SPACE_KEY_TAKEN();
    case "limit_reached":
      return errors.SPACE_LIMIT_REACHED();
    case "member_limit_reached":
      return errors.SPACE_MEMBER_LIMIT_REACHED();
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
  result: { readonly ok: true; readonly space: T } | SpaceRefusal,
  errors: ORPCErrorConstructorMap<SpaceErrorMap>,
): T {
  if (result.ok) return result.space;
  throw refusalError(result, errors);
}

const skipInvitationEmail: SendInvitationEmail = () => Promise.resolve("skipped");

function effectsOf(context: SpacesContext): SpaceMembershipEffects {
  return context.membershipEffects ?? createInvitationMembershipEffects(context.now);
}

export const spacesRouter: Router<SpacesContract, SpacesContext> = os.router({
  create: writer.create.handler(async ({ input, context, errors }) =>
    settle(await createSpace(context.db, context.write, input, context.entitlement), errors),
  ),
  list: authed.list.handler(({ context }) => listSpaces(context.db, context.accountId)),
  get: authed.get.handler(async ({ input, context, errors }) => {
    const space = await findSpace(context.db, context.accountId, input.id);
    if (!space) throw errors.NOT_FOUND();
    return space;
  }),
  update: writer.update.handler(async ({ input, context, errors }) =>
    settle(await updateSpace(context.db, context.write, input), errors),
  ),
  delete: writer.delete.handler(async ({ input, context, errors }) =>
    settle(await deleteSpace(context.db, context.write, input), errors),
  ),
  listDeleted: authed.listDeleted.handler(({ context }) =>
    listDeletedSpaces(context.db, context.accountId, context.now()),
  ),
  collaborators: authed.collaborators.handler(({ context }) =>
    listSpaceCollaborators(context.db, context.memberProfiles, context.accountId),
  ),
  restore: writer.restore.handler(async ({ input, context, errors }) =>
    settle(await restoreSpace(context.db, context.write, input.id, context.entitlement), errors),
  ),
  // Leaving frees a join quota slot and is available to both Members and Guests regardless of write entitlement.
  leave: authed.leave.handler(async ({ input, context, errors }) => {
    const result = await leaveSpace(
      context.db,
      effectsOf(context),
      {
        accountId: context.accountId,
        now: context.now(),
        accountNotDeleting: context.accountNotDeleting(context.accountId),
      },
      input.id,
    );
    if (result.ok) return { left: result.left };
    throw refusalError(result, errors);
  }),
  members: {
    list: authed.members.list.handler(async ({ input, context, errors }) => {
      const members = await listSpaceMembers(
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
      const result = await listSpaceMemberEvents(
        context.db,
        context.memberProfiles,
        context.accountId,
        input.id,
      );
      if (result.ok) return result.events;
      throw refusalError(result, errors);
    }),
    impact: authed.members.impact.handler(async ({ input, context, errors }) => {
      const result = await readSpaceMemberImpact(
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
      const result = await setSpaceMemberRole(
        context.db,
        context.memberProfiles,
        effectsOf(context),
        context.write,
        input,
        context.entitlement,
      );
      if (result.ok) return result.member;
      throw refusalError(result, errors);
    }),
    remove: writer.members.remove.handler(async ({ input, context, errors }) => {
      const result = await removeSpaceMember(context.db, effectsOf(context), context.write, input);
      if (result.ok) return { removed: result.removed };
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
      const result = await getSpaceInviteLink(
        context.db,
        context.accountId,
        input.id,
        context.now(),
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.link;
    }),
    set: writer.inviteLink.set.handler(async ({ input, context, errors }) => {
      const result = await setSpaceInviteLink(
        context.db,
        context.write,
        input,
        context.buildJoinUrl,
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.link;
    }),
    reset: writer.inviteLink.reset.handler(async ({ input, context, errors }) => {
      const result = await resetSpaceInviteLink(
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
      listAccountSpaceInbox(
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
      const result = await getPendingSpaceTransfer(
        context.db,
        context.memberProfiles,
        context.accountId,
        input.id,
      );
      if (result.ok) return result.transfer;
      throw refusalError(result, errors);
    }),
    create: writer.transfer.create.handler(async ({ input, context, errors }) => {
      const result = await createSpaceTransfer(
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
      const result = await cancelSpaceTransfer(context.db, context.write, input.id);
      if (result.ok) return { canceled: result.canceled };
      throw refusalError(result, errors);
    }),
    accept: writer.transfer.accept.handler(async ({ input, context, errors }) => {
      const result = await acceptSpaceTransfer(
        context.db,
        { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
        context.write,
        input,
      );
      if (result.ok) return { space: result.space };
      throw refusalError(result, errors);
    }),
    // Declining a transfer is always available to the designated recipient regardless of write entitlement.
    decline: authed.transfer.decline.handler(async ({ input, context, errors }) => {
      const result = await declineSpaceTransfer(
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

const handler = new OpenAPIHandler(spacesRouter);

// The OpenAPI document is not part of the client contract; it is served by its own handler, tried first so the static
// path wins over `GET /spaces/{id}`.
const documentHandler = new OpenAPIHandler({
  openapi: plain
    .$context<SpacesContext>()
    .use(requireAccount)
    .route({ method: "GET", path: SPACES_OPENAPI_PATH })
    .handler(() => spacesOpenAPIDocument()),
});

/** Serves one Space API request, or returns undefined when no Space route matches so the caller can answer 404. */
export async function handleSpacesRequest(
  request: Request,
  context: SpacesContext,
): Promise<Response | undefined> {
  const options = { prefix: SPACES_API_BASE_PATH, context } as const;
  const document = await documentHandler.handle(request, options);
  if (document.matched) return document.response;
  const { matched, response } = await handler.handle(request, options);
  return matched ? response : undefined;
}
