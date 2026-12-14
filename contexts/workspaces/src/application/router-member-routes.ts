import { implement, type Router } from "@orpc/server";

import { workspacesContract, type WorkspacesContract } from "../contract.ts";
import {
  listWorkspaceMemberEvents,
  listWorkspaceMembers,
  readWorkspaceMemberImpact,
} from "../infrastructure/member-store.ts";
import {
  removeWorkspaceMember,
  setWorkspaceMemberRole,
} from "../infrastructure/member-write-store.ts";
import {
  effectsOf,
  refusalError,
  requireAccount,
  requireWrite,
  syncStoreSnapshot,
  type WorkspacesContext,
} from "./router-context.ts";

// Member routes: list, membership events, impact counts, role changes, and removal.

const os = implement(workspacesContract).$context<WorkspacesContext>();
const authed = os.use(requireAccount);
const writer = authed.use(requireWrite);

export const memberRoutes: Pick<Router<WorkspacesContract, WorkspacesContext>, "members"> = {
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
};
