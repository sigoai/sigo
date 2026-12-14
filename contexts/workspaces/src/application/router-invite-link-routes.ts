import { implement, type Router } from "@orpc/server";

import { workspacesContract, type WorkspacesContract } from "../contract.ts";
import {
  approveAccessRequest,
  createAccessRequest,
  declineAccessRequest,
  listPendingAccessRequests,
  readAccessRequestStatus,
  withdrawAccessRequest,
} from "../infrastructure/access-request-store.ts";
import {
  getWorkspaceInviteLink,
  joinByInviteLink,
  previewInviteLink,
  resetWorkspaceInviteLink,
  setWorkspaceInviteLink,
} from "../infrastructure/invite-link-store.ts";
import {
  refusalError,
  requireAccount,
  requireWrite,
  syncStoreSnapshot,
  type WorkspacesContext,
} from "./router-context.ts";

// Invite link and Access request routes: Owner controls, public preview and join, and the
// non-disclosing request flow.

const os = implement(workspacesContract).$context<WorkspacesContext>();
const authed = os.use(requireAccount);
const writer = authed.use(requireWrite);

export const inviteLinkRoutes: Pick<
  Router<WorkspacesContract, WorkspacesContext>,
  "inviteLink" | "accessRequests"
> = {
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
};
