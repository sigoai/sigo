import { implement, type Router } from "@orpc/server";

import { workspacesContract, type WorkspacesContract } from "../contract.ts";
import { listWorkspaceCollaborators } from "../infrastructure/member-store.ts";
import { leaveWorkspace } from "../infrastructure/member-write-store.ts";
import { checkAddress, liveAddressTarget } from "../infrastructure/workspace-address.ts";
import {
  deleteWorkspace,
  listDeletedWorkspaces,
  restoreWorkspace,
} from "../infrastructure/workspace-deletion-store.ts";
import { findWorkspace, listWorkspaces } from "../infrastructure/workspace-queries.ts";
import { createWorkspace, updateWorkspace } from "../infrastructure/workspace-store.ts";
import { grantChange, requireGrants, settledGrant, verifiedRows } from "./grant-control.ts";
import {
  effectsOf,
  refusalError,
  requireAccount,
  requireWrite,
  settle,
  syncStoreSnapshot,
  type WorkspacesContext,
} from "./router-context.ts";

// Workspace lifecycle routes: create, list, get, update, delete, restore, collaborators, and leave.

const os = implement(workspacesContract).$context<WorkspacesContext>();
const authed = os.use(requireAccount);
const writer = authed.use(requireWrite);

export const workspaceLifecycleRoutes: Pick<
  Router<WorkspacesContract, WorkspacesContext>,
  | "address"
  | "resolveAddress"
  | "create"
  | "list"
  | "get"
  | "update"
  | "delete"
  | "listDeleted"
  | "collaborators"
  | "restore"
  | "leave"
> = {
  address: authed.address.handler(async ({ context, input, errors }) => {
    if (input.id) {
      await requireGrants(context, input.id);
      const workspace = await findWorkspace(context.db, context.accountId, input.id);
      if (workspace?.role !== "owner") throw errors.NOT_FOUND();
    }
    return checkAddress(context.db, input.address, input.id);
  }),
  resolveAddress: authed.resolveAddress.handler(async ({ context, input }) => {
    const id = await liveAddressTarget(context.db, input.address);
    if (!id) return { kind: "missing" };
    await requireGrants(context, id);
    const workspace = await findWorkspace(context.db, context.accountId, id);
    return workspace ? { kind: "member", workspace } : { kind: "request", workspaceId: id };
  }),
  create: writer.create.handler(async ({ input, context, errors }) => {
    const workspace = settle(
      await createWorkspace(
        context.db,
        { ...context.write, grants: context.grants },
        input,
        context.entitlement,
      ),
      errors,
    );
    await syncStoreSnapshot(context, workspace.id, "init");
    return workspace;
  }),
  list: authed.list.handler(async ({ context }) =>
    verifiedRows(context, await listWorkspaces(context.db, context.accountId), (r) => r.id),
  ),
  get: authed.get.handler(async ({ input, context, errors }) => {
    await requireGrants(context, input.id);
    const workspace = await findWorkspace(context.db, context.accountId, input.id);
    if (!workspace) throw errors.NOT_FOUND();
    return workspace;
  }),
  update: writer.update.handler(async ({ input, context, errors }) => {
    const workspace = settle(
      await grantChange(
        context,
        input.id,
        "updateWorkspace",
        () => updateWorkspace(context.db, context.write, input),
        JSON.stringify([input.key ?? null, input.membersCanInvite ?? null]),
      ),
      errors,
    );
    if (input.key !== undefined) await syncStoreSnapshot(context, workspace.id, "roster");
    return workspace;
  }),
  delete: writer.delete.handler(async ({ input, context, errors }) => {
    const workspace = settle(
      await grantChange(context, input.id, "deleteWorkspace", () =>
        deleteWorkspace(context.db, context.write, input),
      ),
      errors,
    );
    await syncStoreSnapshot(context, workspace.id, "deleted");
    return workspace;
  }),
  listDeleted: authed.listDeleted.handler(async ({ context }) =>
    verifiedRows(
      context,
      await listDeletedWorkspaces(context.db, context.accountId, context.now()),
      (r) => r.id,
    ),
  ),
  collaborators: authed.collaborators.handler(({ context }) =>
    listWorkspaceCollaborators(context.db, context.memberProfiles, context.accountId, (id) =>
      settledGrant(context, id).then((current) => current === true),
    ),
  ),
  restore: writer.restore.handler(async ({ input, context, errors }) => {
    const workspace = settle(
      await grantChange(context, input.id, "restoreWorkspace", () =>
        restoreWorkspace(context.db, context.write, input.id, context.entitlement),
      ),
      errors,
    );
    await syncStoreSnapshot(context, workspace.id, "restored");
    return workspace;
  }),
  // Leaving frees a join quota slot and is available to both Members and Guests regardless of write entitlement.
  leave: authed.leave.handler(async ({ input, context, errors }) => {
    const result = await grantChange(context, input.id, "leaveWorkspace", () =>
      leaveWorkspace(
        context.db,
        effectsOf(context),
        {
          accountId: context.accountId,
          now: context.now(),
          accountNotDeleting: context.accountNotDeleting(context.accountId),
        },
        input.id,
      ),
    );
    if (result.ok) {
      if (result.left) await syncStoreSnapshot(context, input.id, "roster");
      return { left: result.left };
    }
    throw refusalError(result, errors);
  }),
};
