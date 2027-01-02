import { implement, type Router } from "@orpc/server";

import { workspacesContract, type WorkspacesContract } from "../contract.ts";
import { resolveTargetWorkspaceId } from "../infrastructure/access-request-shared.ts";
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
  grantChange,
  linkWorkspace,
  requestWorkspace,
  requireGrants,
  settledGrant,
} from "./grant-control.ts";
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
      await requireGrants(context, input.id);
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
      const result = await grantChange(
        context,
        input.id,
        "setWorkspaceInviteLink",
        () => setWorkspaceInviteLink(context.db, context.write, input, context.buildJoinUrl),
        JSON.stringify([input.enabled, input.role ?? null]),
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.link;
    }),
    reset: writer.inviteLink.reset.handler(async ({ input, context, errors }) => {
      const result = await grantChange(context, input.id, "resetWorkspaceInviteLink", () =>
        resetWorkspaceInviteLink(context.db, context.write, input.id, context.buildJoinUrl),
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.link;
    }),
    // Public by secret token (no sign-in required, ADR-0052).
    preview: os.inviteLink.preview.handler(async ({ input, context }) => {
      await requireGrants(context, await linkWorkspace(context, input.token));
      return previewInviteLink(
        context.db,
        { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
        input.token,
        context.accountId,
        context.now(),
      );
    }),
    join: writer.inviteLink.join.handler(async ({ input, context, errors }) => {
      const result = await grantChange(
        context,
        await linkWorkspace(context, input.token),
        "joinByInviteLink",
        () =>
          joinByInviteLink(
            context.db,
            { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
            context.write,
            input.token,
          ),
      );
      if (!result.ok) throw refusalError(result, errors);
      await syncStoreSnapshot(context, result.output.workspace.id, "roster");
      return result.output;
    }),
  },
  accessRequests: {
    create: writer.accessRequests.create.handler(async ({ input, context, errors }) => {
      const result = await grantChange(
        context,
        await resolveTargetWorkspaceId(context.db, input.target),
        "createAccessRequest",
        () => createAccessRequest(context.db, context.write, input),
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.output;
    }),
    status: authed.accessRequests.status.handler(async ({ input, context }) => {
      const id = await resolveTargetWorkspaceId(context.db, input.target);
      if (!id) return { status: "none" as const };
      const status = await readAccessRequestStatus(context.db, context.accountId, id);
      const current = await settledGrant(context, id, context.accountId);
      return current === true ? status : { status: "none" as const };
    }),
    withdraw: authed.accessRequests.withdraw.handler(async ({ input, context, errors }) => {
      const result = await grantChange(
        context,
        await requestWorkspace(context, input.requestId),
        "withdrawAccessRequest",
        () =>
          withdrawAccessRequest(
            context.db,
            {
              accountId: context.accountId,
              now: context.now(),
              accountNotDeleting: context.accountNotDeleting(context.accountId),
            },
            input.requestId,
          ),
      );
      if (!result.ok) throw refusalError(result, errors);
      return { withdrawn: result.withdrawn };
    }),
    list: authed.accessRequests.list.handler(async ({ input, context, errors }) => {
      await requireGrants(context, input.id);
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
      const result = await grantChange(
        context,
        input.id,
        "approveAccessRequest",
        () =>
          approveAccessRequest(
            context.db,
            {
              memberProfiles: context.memberProfiles,
              entitlement: context.entitlement,
              accountNotDeleting: context.accountNotDeleting,
            },
            context.write,
            input,
          ),
        JSON.stringify([input.requestId, input.role ?? "member"]),
      );
      if (!result.ok) throw refusalError(result, errors);
      await syncStoreSnapshot(context, input.id, "roster");
      return result.output;
    }),
    decline: writer.accessRequests.decline.handler(async ({ input, context, errors }) => {
      const result = await grantChange(context, input.id, "declineAccessRequest", () =>
        declineAccessRequest(context.db, context.memberProfiles, context.write, input),
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.output;
    }),
  },
};
