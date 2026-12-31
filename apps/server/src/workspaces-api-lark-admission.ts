import { accountAcceptsRegistration } from "@sigo/accounts/server";
import { admitMember, larkAvailable, type WorkspaceEntitlement } from "@sigo/workspaces/server";
import { and, eq, isNotNull, isNull, notExists } from "drizzle-orm";

import type { ApiEnv } from "./api.ts";
import { openDatabase, type Database } from "./database.ts";
import { companyProof } from "./lark-verification.ts";
import {
  workspaceLarkApps as bindings,
  workspaceMemberships as members,
  workspaces,
} from "./schema.ts";
import { activeStore } from "./workspace-admission.ts";

export async function verificationTarget(db: Database, id: string) {
  const [row] = await db
    .select({ connection: bindings.connectionId })
    .from(bindings)
    .innerJoin(workspaces, eq(workspaces.id, bindings.workspaceId))
    .where(
      and(
        eq(workspaces.id, id),
        isNotNull(bindings.enabledAt),
        isNull(workspaces.deletedAt),
        larkAvailable(),
      ),
    );
  return row?.connection;
}

// An ordinary sign-in can also be a join. Keep session issuance independent
// of quota refusals, and let admission recheck the live policy in its batch.
export async function joinCompany(
  env: ApiEnv,
  db: Database,
  id: string,
  accountId: string,
  entitlement: WorkspaceEntitlement,
) {
  const [candidate] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .innerJoin(bindings, eq(bindings.workspaceId, workspaces.id))
    .where(
      and(
        eq(workspaces.id, id),
        isNull(workspaces.deletedAt),
        isNotNull(bindings.enabledAt),
        eq(bindings.autoJoin, 1),
        larkAvailable(),
        notExists(
          db
            .select()
            .from(members)
            .where(and(eq(members.workspaceId, id), eq(members.accountId, accountId))),
        ),
      ),
    );
  if (!candidate || !(await entitlement.allowsWrites(accountId))) return;
  const journal = env.WORKSPACE_GRANTS.getByName(id);
  const token = await journal.begin(id, "joinWithLark", accountId);
  if (!token || token === "busy") return;
  const joined = await admitMember(
    Object.assign(openDatabase(db.$client), { larkProof: companyProof }),
    {
      workspaceId: id,
      accountId,
      role: "member",
      via: "lark",
      invitedBy: null,
      now: Date.now(),
      accountNotDeleting: accountAcceptsRegistration(db, accountId),
      entitlement,
    },
  );
  await journal.finish(id, token, joined.ok);
  if (!joined.ok || joined.alreadyMember) return;
  const snapshot = await journal.roster(id);
  if (snapshot)
    await (await activeStore(env.WORKSPACE_STORE, env.WORKSPACE_GRANTS, id)).pushRoster(snapshot);
}
