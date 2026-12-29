import { workspaceRoleSchema } from "@sigo/workspaces/contract";
import type { WorkspaceRosterSnapshot } from "@sigo/workspaces/server";
import { DurableObject } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { openDatabase } from "./database.ts";
import { accounts } from "./schema.ts";
import { digest, readGrants } from "./workspace-grant-state.ts";

const recordSchema = z.object({
  seq: z.int().positive(),
  event: z.enum(["intent", "commit"]),
  token: z.string(),
  operation: z.string(),
  subject: z.string().nullable(),
  actor: z.string().nullable(),
  state: z.string(),
  hash: z.string(),
});
type RecordRow = z.infer<typeof recordSchema>;

function fingerprint(id: string, previous: string, row: Omit<RecordRow, "hash">) {
  return digest(
    JSON.stringify([
      1,
      id,
      previous,
      row.seq,
      row.event,
      row.token,
      row.operation,
      row.subject,
      row.actor,
      row.state,
    ]),
  );
}

/** A separate namespace survives D1 repair and WorkspaceStore or room point-in-time restore.
 * No public fetch handler. Only the Worker may record an intent or confirm its own result.
 */
export class WorkspaceGrants extends DurableObject<{ DB: D1Database }> {
  constructor(ctx: DurableObjectState, env: { DB: D1Database }) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS grant_log(seq INTEGER PRIMARY KEY,event TEXT NOT NULL,token TEXT NOT NULL,operation TEXT NOT NULL,subject TEXT,actor TEXT,state TEXT NOT NULL,hash TEXT NOT NULL UNIQUE)",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS grant_head(singleton INTEGER PRIMARY KEY CHECK(singleton=1), hash TEXT NOT NULL)",
    );
  }

  private verified: RecordRow | undefined;
  private async latest(id: string) {
    if (this.ctx.id.name !== id) throw new Error("Wrong Workspace grant journal");
    const sql = this.ctx.storage.sql;
    const head = sql.exec("SELECT hash FROM grant_head").toArray()[0]?.hash;
    if (
      this.verified &&
      this.verified.hash === head &&
      sql.exec("SELECT count(*) AS n FROM grant_log").one().n === this.verified.seq
    )
      return this.verified;
    let last: RecordRow | undefined;
    for (;;) {
      const page = sql
        .exec("SELECT * FROM grant_log WHERE seq>? ORDER BY seq LIMIT 16", last?.seq ?? 0)
        .toArray();
      if (!page.length) break;
      for (const raw of page) {
        const row = recordSchema.parse(raw);
        if (
          row.seq !== (last?.seq ?? 0) + 1 ||
          row.hash !== (await fingerprint(id, last?.hash ?? "", row)) ||
          (row.event === "intent"
            ? last?.event === "intent" || row.state !== (last?.state ?? "null")
            : last?.event !== "intent" || row.token !== last.token)
        ) {
          throw new Error("Incomplete Workspace grant journal");
        }
        last = row;
      }
    }
    if (last?.hash !== head) throw new Error("Missing Workspace grant evidence");
    this.verified = last;
    return last;
  }

  private async append(
    id: string,
    last: RecordRow | undefined,
    event: Omit<RecordRow, "hash" | "seq">,
  ) {
    const seq = (last?.seq ?? 0) + 1;
    const hash = await fingerprint(id, last?.hash ?? "", { seq, ...event });
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      sql.exec(
        "INSERT INTO grant_log VALUES(?,?,?,?,?,?,?,?)",
        seq,
        event.event,
        event.token,
        event.operation,
        event.subject,
        event.actor,
        event.state,
        hash,
      );
      sql.exec("INSERT OR REPLACE INTO grant_head VALUES(1,?)", hash);
    });
    this.verified = { seq, hash, ...event };
  }

  async confirmedPurge(id: string) {
    const last = await this.evidence(id);
    return last?.phase === "commit" && last.operation === "purge" && last.state === "null";
  }

  async roster(id: string): Promise<WorkspaceRosterSnapshot | null> {
    const grants = await this.current(id);
    if (!grants) return null;
    return {
      workspaceId: id,
      workspaceKey: grants.key,
      rosterVersion: grants.rosterVersion,
      deletedAt: grants.deletedAt,
      members: grants.members.map(({ accountId, role }) => ({
        accountId,
        role: workspaceRoleSchema.parse(role),
      })),
    };
  }

  current(id: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const last = await this.latest(id);
      if (last?.event !== "commit" || last.state === "null") return null;
      const grants = await readGrants(this.env.DB, id);
      return JSON.stringify(grants) === last.state ? grants : null;
    });
  }

  // Read-only recovery evidence remains available even when D1 has disappeared. A pending
  // intent makes the previous state diagnostic only, never usable for admission.
  evidence(id: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const last = await this.latest(id);
      return last
        ? {
            sequence: last.seq,
            hash: last.hash,
            phase: last.event,
            operation: last.operation,
            subject: last.subject,
            actor: last.actor,
            state: last.state,
          }
        : null;
    });
  }

  // A privileged migration must compare this proposal against independently reviewed records.
  // Never construct a baseline on a read or accept the historical WorkspaceStore roster.
  async proposal(id: string) {
    const state = await readGrants(this.env.DB, id);
    return state ? { state, digest: await digest(JSON.stringify(state)) } : null;
  }

  begin(id: string, operation: string, actor: string | null, subject?: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const last = await this.latest(id);
      if (operation === "purge" && actor) {
        const db = openDatabase(this.env.DB);
        const [account] = await db
          .select({ deleting: accounts.deleting })
          .from(accounts)
          .where(eq(accounts.id, actor));
        if (!account?.deleting) return null;
      }
      if (last?.event === "intent") {
        if (operation !== "purge") return "busy";
        if (
          last.operation === operation &&
          last.actor === actor &&
          last.subject === subject &&
          last.state === JSON.stringify(await readGrants(this.env.DB, id))
        )
          return last.token;
        return null;
      }
      if (last?.state === "null") return null;
      const state = JSON.stringify(await readGrants(this.env.DB, id));
      if (operation === "create" || operation === "baseline") {
        if (last || (operation === "create") !== (state === "null")) return null;
      } else if (!last || last.state !== state) return null;
      const token = crypto.randomUUID();
      await this.append(id, last, {
        event: "intent",
        operation,
        actor,
        subject: subject ?? null,
        token,
        state: last?.state ?? "null",
      });
      return token;
    });
  }

  finish(id: string, token: string, applied = true, reviewedDigest?: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const last = await this.latest(id);
      if (last?.token !== token) {
        if (
          this.ctx.storage.sql
            .exec("SELECT 1 FROM grant_log WHERE token=? AND event='commit'", token)
            .toArray().length
        )
          return;
        throw new Error("Unknown Workspace grant intent");
      }
      if (last.event === "commit") return;
      const grants = await readGrants(this.env.DB, id);
      const { actor, operation, subject } = last;
      const state = JSON.stringify(grants);
      if (operation === "baseline" || operation === "reviewedRepair") {
        if (!grants || reviewedDigest !== (await digest(state)))
          throw new Error("Unverified Workspace baseline");
      } else if (!applied ? state !== last.state : !validChange(last, grants)) {
        throw new Error("Unexpected Workspace grant change");
      }
      await this.append(id, last, { event: "commit", token, operation, subject, actor, state });
    });
  }
}

const beforeSchema = z.object({
  key: z.string(),
  owner: z.string(),
  version: z.int(),
  rosterVersion: z.int(),
  deletedAt: z.number().nullable(),
  membersCanInvite: z.boolean(),
  members: z.array(z.object({ accountId: z.string(), role: z.string() })),
  invitations: z.array(
    z.object({
      id: z.string(),
      role: z.string(),
      by: z.string(),
      expiresAt: z.number(),
      proof: z.string(),
    }),
  ),
  link: z.object({ proof: z.string(), role: z.string(), enabled: z.boolean() }).nullable(),
  offers: z.array(z.object({ id: z.string(), from: z.string(), to: z.string() })),
  pending: z.array(z.object({ id: z.string(), accountId: z.string() })),
});

const unchanged = (items: readonly unknown[], value: unknown) =>
  items.some((item) => JSON.stringify(item) === JSON.stringify(value));

function validChange(
  { operation, actor, subject, state }: RecordRow,
  next: Awaited<ReturnType<typeof readGrants>>,
) {
  // A rollback to the exact pre-image must not silently cancel a successful revocation.
  if (operation === "purge" && state === JSON.stringify(next)) return true;
  if (operation === "revokeInvitation" && next?.invitations.some((r) => r.id === subject))
    return false;
  if (operation === "deleteWorkspace" && next?.deletedAt === null) return false;
  if (operation === "restoreWorkspace" && next?.deletedAt !== null) return false;
  if (operation === "cancelWorkspaceTransfer" && next?.offers.length) return false;
  if (operation === "create")
    return (
      next !== null &&
      next.owner === actor &&
      next.members.length === 1 &&
      !next.invitations.length &&
      !next.link &&
      !next.offers.length &&
      !next.pending.length &&
      next.version === 1 &&
      next.rosterVersion === 1 &&
      !next.deletedAt
    );
  const before = beforeSchema.parse(JSON.parse(state));
  if (!next)
    return (
      operation === "purge" && (actor === before.owner || (!actor && before.deletedAt !== null))
    );
  if (
    next.version < before.version ||
    next.version > before.version + 1 ||
    next.rosterVersion < before.rosterVersion ||
    next.rosterVersion > before.rosterVersion + 1
  )
    return false;
  if (
    next.deletedAt !== before.deletedAt &&
    (actor !== before.owner ||
      operation !== (next.deletedAt === null ? "restoreWorkspace" : "deleteWorkspace"))
  )
    return false;
  if (operation === "updateWorkspace" && subject && actor === before.owner) {
    const [key, canInvite] = z
      .tuple([z.string().nullable(), z.boolean().nullable()])
      .parse(JSON.parse(subject));
    if (
      next.membersCanInvite !== (canInvite ?? before.membersCanInvite) ||
      next.key !== (key ?? before.key)
    )
      return false;
  } else if (next.membersCanInvite !== before.membersCanInvite || next.key !== before.key)
    return false;
  if (operation === "resetWorkspaceInviteLink" && next.link?.proof === before.link?.proof)
    return false;
  if (operation === "setWorkspaceInviteLink" && subject) {
    const [enabled, role] = z
      .tuple([z.boolean(), z.string().nullable()])
      .parse(JSON.parse(subject));
    if (enabled !== Boolean(next.link?.enabled) || (enabled && role && role !== next.link?.role))
      return false;
  }

  if (
    JSON.stringify(next.link) !== JSON.stringify(before.link) &&
    !(
      actor === before.owner &&
      (operation === "setWorkspaceInviteLink" || operation === "resetWorkspaceInviteLink")
    )
  )
    return false;
  for (const invite of next.invitations) {
    if (unchanged(before.invitations, invite)) continue;
    if (operation === "resendInvitation" && invite.id === subject) continue;
    if (operation !== "createInvitations" || invite.by !== actor) return false;
  }
  if (
    next.pending.some(
      (r) =>
        !unchanged(before.pending, r) &&
        (operation !== "createAccessRequest" || r.accountId !== actor),
    )
  )
    return false;
  if (
    next.offers.some(
      (r) =>
        !unchanged(before.offers, r) &&
        (operation !== "createWorkspaceTransfer" || r.to !== subject || r.from !== actor),
    )
  )
    return false;
  const expected = new Map(before.members.map((m) => [m.accountId, m.role]));
  if (
    operation === "acceptWorkspaceTransfer" &&
    actor &&
    before.offers.some((r) => r.from === before.owner && r.to === actor)
  ) {
    expected.set(before.owner, "member");
    expected.set(actor, "owner");
  }
  if (operation === "setWorkspaceMemberRole" && subject && actor === before.owner) {
    const [id, role] = z
      .tuple([z.string(), z.enum(["member", "guest"])])
      .parse(JSON.parse(subject));
    if (expected.has(id)) expected.set(id, role);
  }
  if (operation === "removeWorkspaceMember" && subject && actor === before.owner)
    expected.delete(subject);
  if ((operation === "leaveWorkspace" || operation === "purge") && actor) expected.delete(actor);
  if (operation === "approveAccessRequest" && subject) {
    const [id, role] = z
      .tuple([z.string(), z.enum(["member", "guest"])])
      .parse(JSON.parse(subject));
    const request = before.pending.find((r) => r.id === id);
    if (request) expected.set(request.accountId, role);
  }
  if (operation === "joinByInviteLink" && actor && before.link?.enabled && !expected.has(actor))
    expected.set(actor, before.link.role);
  if (operation === "acceptInvitation" && actor && !expected.has(actor)) {
    const accepted = before.invitations.find((r) => !next.invitations.some((i) => i.id === r.id));
    if (accepted) expected.set(actor, accepted.role);
  }
  return (
    expected.size === next.members.length &&
    next.members.every((m) => expected.get(m.accountId) === m.role)
  );
}
