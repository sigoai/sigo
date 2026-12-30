import { implement, type Router } from "@orpc/server";

import { workspacesContract, type WorkspacesContract } from "../contract.ts";
import {
  acceptInvitation,
  checkInvitations,
  createInvitations,
  declineInvitation,
  listPendingInvitations,
  previewInvitation,
  previewInvitationById,
  resendInvitation,
  revokeInvitation,
} from "../infrastructure/invitation-store.ts";
import { grantChange, invitationWorkspace, requireGrants } from "./grant-control.ts";
import {
  refusalError,
  requireAccount,
  requireWrite,
  sessionRequired,
  skipInvitationEmail,
  syncStoreSnapshot,
  type WorkspacesContext,
} from "./router-context.ts";

// Invitation routes: create, check, list, revoke, resend, preview, accept, and decline.

const os = implement(workspacesContract).$context<WorkspacesContext>();
const authed = os.use(requireAccount);
const writer = authed.use(requireWrite);

export const invitationRoutes: Pick<
  Router<WorkspacesContract, WorkspacesContext>,
  "invitations"
> = {
  invitations: {
    create: writer.invitations.create.handler(async ({ input, context, errors }) => {
      const result = await grantChange(context, input.id, "createInvitations", () =>
        createInvitations(
          context.db,
          {
            memberProfiles: context.memberProfiles,
            memberProfilesByEmails: context.memberProfilesByEmails,
            sendInvitationEmail: context.sendInvitationEmail ?? skipInvitationEmail,
            entitlement: context.entitlement,
          },
          context.write,
          input,
        ),
      );
      if (!result.ok) throw refusalError(result, errors);
      await context.wakeMembershipAlerts?.(input.id);
      return result.output;
    }),
    check: authed.invitations.check.handler(async ({ input, context, errors }) => {
      await requireGrants(context, input.id);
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
      await requireGrants(context, input.id);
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
      const result = await grantChange(
        context,
        input.id,
        "revokeInvitation",
        () => revokeInvitation(context.db, context.write, input),
        input.invitationId,
      );
      if (!result.ok) throw refusalError(result, errors);
      await context.wakeMembershipAlerts?.(input.id);
      return result.revoked;
    }),
    resend: writer.invitations.resend.handler(async ({ input, context, errors }) => {
      const result = await grantChange(
        context,
        input.id,
        "resendInvitation",
        () =>
          resendInvitation(
            context.db,
            {
              memberProfiles: context.memberProfiles,
              memberProfilesByEmails: context.memberProfilesByEmails,
              sendInvitationEmail: context.sendInvitationEmail ?? skipInvitationEmail,
              entitlement: context.entitlement,
            },
            context.write,
            input,
          ),
        input.invitationId,
      );
      if (!result.ok) throw refusalError(result, errors);
      await context.wakeMembershipAlerts?.(input.id);
      return result.invitation;
    }),
    // Public by secret token (no sign-in required, ADR-0052), or authenticated by invitationId for verified matching email.
    preview: os.invitations.preview.handler(async ({ input, context, errors }) => {
      await requireGrants(context, await invitationWorkspace(context, input));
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
      const result = await grantChange(
        context,
        await invitationWorkspace(context, input),
        "acceptInvitation",
        () =>
          acceptInvitation(
            context.db,
            { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
            context.write,
            input,
          ),
      );
      if (!result.ok) throw refusalError(result, errors);
      await syncStoreSnapshot(context, result.output.workspace.id, "roster");
      await context.wakeMembershipAlerts?.(result.output.workspace.id);
      return result.output;
    }),
    decline: authed.invitations.decline.handler(async ({ input, context, errors }) => {
      const result = await grantChange(
        context,
        await invitationWorkspace(context, input),
        "declineInvitation",
        () =>
          declineInvitation(
            context.db,
            context.memberProfiles,
            {
              accountId: context.accountId,
              now: context.now(),
              accountNotDeleting: context.accountNotDeleting(context.accountId),
            },
            input,
          ),
      );
      if (!result.ok) throw refusalError(result, errors);
      await context.wakeMembershipAlerts?.(result.workspaceId);
      return { declined: true as const };
    }),
  },
};
