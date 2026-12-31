import { workspaceRoleSchema } from "@sigo/workspaces/contract";
import { z } from "zod";

import type { WorkspaceGrantLog } from "./workspace-grant-log.ts";
import { type beforeSchema, readGrants, validChange } from "./workspace-grant-state.ts";
import { recoverWorkspace, type RecoveryBindings } from "./workspace-recovery.ts";

const rosterMember = ({ accountId, role }: { accountId: string; role: string }) => ({
  accountId,
  role: workspaceRoleSchema.parse(role),
});
export function snapshotOf(grants: z.infer<typeof beforeSchema> & { id: string }) {
  return {
    workspaceId: grants.id,
    workspaceKey: grants.key,
    rosterVersion: grants.rosterVersion,
    deletedAt: grants.deletedAt,
    members: grants.members.filter((m) => !m.paused).map(rosterMember),
    paused: grants.members.filter((m) => m.paused).map(rosterMember),
  };
}

export async function changeMemberPause(
  id: string,
  accountId: string,
  paused: boolean,
  log: WorkspaceGrantLog,
  storage: DurableObjectStorage,
  env: RecoveryBindings,
) {
  z.tuple([z.string().min(1), z.boolean()]).parse([accountId, paused]);
  const last = await log.latest(id);
  if (!last || last.state === "null") return null;
  const operation = paused ? "pauseMember" : "resumeMember";
  const retry = last.event === "intent";
  if (retry && (last.operation !== operation || last.subject !== accountId)) return null;
  const route = await recoverWorkspace(storage, env, id, { type: "status" }, async () => null);
  if (route?.phase !== "open") return null;
  const current = await readGrants(env.DB, id);
  if (!current || current.deletedAt !== null) return null;
  const event = {
    operation,
    subject: accountId,
    actor: null,
    token: retry ? last.token : crypto.randomUUID(),
  };
  if (JSON.stringify(current) !== last.state) {
    if (!retry || !validChange(last, current)) return null;
    await log.append(id, last, {
      ...event,
      event: "commit",
      state: JSON.stringify(current),
    });
    return snapshotOf(current);
  }
  const member = current.members.find((m) => m.accountId === accountId);
  if (member?.role !== "member") return null;
  if (Boolean(member.paused) === paused) return snapshotOf(current);
  if (!retry) await log.append(id, last, { ...event, event: "intent", state: last.state });
  const intent = await log.latest(id);
  if (!intent || intent.event !== "intent") throw new Error("Missing pause intent");
  const db = env.DB;
  const changed = db.prepare(
    "SELECT CASE WHEN changes()<>1 THEN json('Workspace pause conflict') ELSE 1 END",
  );
  await db.batch([
    db
      .prepare(
        "UPDATE workspace_memberships SET paused=? WHERE workspace_id=? AND account_id=? AND role='member' AND paused=?",
      )
      .bind(Number(paused), id, accountId, Number(!paused)),
    changed,
    db
      .prepare(
        "UPDATE workspaces SET roster_version=roster_version+1 WHERE id=? AND roster_version=? AND deleted_at IS NULL",
      )
      .bind(id, current.rosterVersion),
    changed,
  ]);
  const next = await readGrants(db, id);
  if (!next || !validChange(intent, next)) throw new Error("Unexpected Workspace pause change");
  await log.append(id, intent, { ...event, event: "commit", state: JSON.stringify(next) });
  return snapshotOf(next);
}
