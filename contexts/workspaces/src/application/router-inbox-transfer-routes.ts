import { implement, type Router } from "@orpc/server";

import { workspacesContract, type WorkspacesContract } from "../contract.ts";
import {
  listAccountWorkspaceInbox,
  markAccountNotificationRead,
} from "../infrastructure/inbox-store.ts";
import {
  acceptWorkspaceTransfer,
  cancelWorkspaceTransfer,
  createWorkspaceTransfer,
  declineWorkspaceTransfer,
  getPendingWorkspaceTransfer,
} from "../infrastructure/transfer-store.ts";
import { grantChange, requireGrants, verifiedRows } from "./grant-control.ts";
import {
  refusalError,
  requireAccount,
  requireWrite,
  syncStoreSnapshot,
  type WorkspacesContext,
} from "./router-context.ts";

// Inbox and ownership transfer routes: actionable Workspace items, notification reads, and the
// Owner's offer with the recipient's response.

const os = implement(workspacesContract).$context<WorkspacesContext>();
const authed = os.use(requireAccount);
const writer = authed.use(requireWrite);

export const inboxAndTransferRoutes: Pick<
  Router<WorkspacesContract, WorkspacesContext>,
  "inbox" | "transfer"
> = {
  inbox: {
    list: authed.inbox.list.handler(async ({ context }) => {
      const inbox = await listAccountWorkspaceInbox(
        context.db,
        context,
        context.accountId,
        context.now(),
      );
      return {
        ...inbox,
        items: await verifiedRows(context, inbox.items, (r) => r.workspace.id),
        ...(inbox.waiting && {
          waiting: await verifiedRows(context, inbox.waiting, (r) => r.workspace.id),
        }),
        ...(inbox.waitingReviews && {
          waitingReviews: await verifiedRows(context, inbox.waitingReviews, (r) => r.workspace.id),
        }),
        ...(inbox.waitingMentions && {
          waitingMentions: await verifiedRows(
            context,
            inbox.waitingMentions,
            (r) => r.workspace.id,
          ),
        }),
      };
    }),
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
      await requireGrants(context, input.id);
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
      const result = await grantChange(
        context,
        input.id,
        "createWorkspaceTransfer",
        () => createWorkspaceTransfer(context.db, context.memberProfiles, context.write, input),
        input.toAccountId,
      );
      if (result.ok) {
        await context.wakeMembershipAlerts?.(input.id);
        return result.transfer;
      }
      throw refusalError(result, errors);
    }),
    cancel: writer.transfer.cancel.handler(async ({ input, context, errors }) => {
      const result = await grantChange(context, input.id, "cancelWorkspaceTransfer", () =>
        cancelWorkspaceTransfer(context.db, context.write, input.id),
      );
      if (result.ok) {
        await context.wakeMembershipAlerts?.(input.id);
        return { canceled: result.canceled };
      }
      throw refusalError(result, errors);
    }),
    accept: writer.transfer.accept.handler(async ({ input, context, errors }) => {
      const result = await grantChange(context, input.id, "acceptWorkspaceTransfer", () =>
        acceptWorkspaceTransfer(
          context.db,
          { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
          context.write,
          input,
        ),
      );
      if (result.ok) {
        await syncStoreSnapshot(context, result.workspace.id, "roster");
        await context.wakeMembershipAlerts?.(input.id);
        return { workspace: result.workspace };
      }
      throw refusalError(result, errors);
    }),
    // Declining a transfer is always available to the designated recipient regardless of write entitlement.
    decline: authed.transfer.decline.handler(async ({ input, context, errors }) => {
      const result = await grantChange(context, input.id, "declineWorkspaceTransfer", () =>
        declineWorkspaceTransfer(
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
      if (result.ok) {
        await context.wakeMembershipAlerts?.(input.id);
        return { declined: true as const };
      }
      throw refusalError(result, errors);
    }),
  },
};
