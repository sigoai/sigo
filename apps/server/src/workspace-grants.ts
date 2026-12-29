import { workspaceRoleSchema } from "@sigo/workspaces/contract";
import type { WorkspaceRosterSnapshot } from "@sigo/workspaces/server";
import { DurableObject } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { openDatabase } from "./database.ts";
import { accounts } from "./schema.ts";
import { digest, readGrants, validChange } from "./workspace-grant-state.ts";
import {
  recoverWorkspace,
  captureRoute,
  initializeRecovery,
  type RecoveryBindings,
  type RecoveryCommand,
} from "./workspace-recovery.ts";
import { boundedCapture, pinRooms } from "./workspace-store-capture.ts";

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
export class WorkspaceGrants extends DurableObject<RecoveryBindings> {
  constructor(ctx: DurableObjectState, env: RecoveryBindings) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS issued_bindings(binding TEXT PRIMARY KEY)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS active_work(ticket TEXT PRIMARY KEY)");
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS routed_rooms(binding TEXT,room TEXT,PRIMARY KEY(binding,room))",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS recovery_operations(operation TEXT PRIMARY KEY)",
    );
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

  // Each content writer and projection callback holds active_work until completion.
  // Never wait for an admission to drain inside the input gate that handles its release.
  // Busy Workspaces skip this attempt. Idle ones queue new admissions only while pinning.
  capture(id: string) {
    if (this.ctx.id.name !== id) throw new Error("Wrong capture journal");
    return this.ctx.blockConcurrencyWhile(() =>
      boundedCapture((deadline) => this.captureUnderBarrier(id, deadline)),
    );
  }

  private async captureUnderBarrier(id: string, deadline: number) {
    const route = await captureRoute(this.ctx.storage, this.env, id);
    if (!route) return null;
    const last = await this.latest(id);
    if (last?.event !== "commit") return null;
    const grants = await readGrants(this.env.DB, id);
    if (!grants || JSON.stringify(grants) !== last.state) return null;
    const pointId = crypto.randomUUID();
    const capturedAt = Date.now();
    const store = await this.env.WORKSPACE_STORE.getByName(route.bindingId).pinRecoverySlice(
      { pointId, deadline },
      id,
      grants.rosterVersion,
    );
    const routed = new Set(
      this.ctx.storage.sql
        .exec<{ room: string }>("SELECT room FROM routed_rooms WHERE binding=?", route.bindingId)
        .toArray()
        .map((row) => row.room),
    );
    if (Date.now() >= deadline) return null;
    const rooms = await pinRooms(
      this.env,
      route.bindingId,
      { pointId, deadline },
      store.rooms,
      routed,
    );
    if (
      JSON.stringify(await readGrants(this.env.DB, id)) !== last.state ||
      JSON.stringify(await captureRoute(this.ctx.storage, this.env, id)) !==
        JSON.stringify(route) ||
      Date.now() >= deadline
    )
      return null;
    return {
      ...route,
      format: 1 as const,
      tables: store.tables,
      rooms,
      pointId,
      capturedAt,
      grantHash: last.hash,
      rosterVersion: grants.rosterVersion,
      version: grants.version,
      grants,
    };
  }

  recovery(id: string, command: RecoveryCommand) {
    if (this.ctx.id.name !== id) throw new Error("Wrong recovery journal");
    return this.ctx.blockConcurrencyWhile(() =>
      recoverWorkspace(this.ctx.storage, this.env, id, command, async () => {
        const last = await this.latest(id);
        if (last?.event !== "commit") return null;
        const grants = await readGrants(this.env.DB, id);
        if (!grants || JSON.stringify(grants) !== last.state) return null;
        return { hash: last.hash, version: grants.version, rosterVersion: grants.rosterVersion };
      }),
    );
  }

  async purgeBindings(id: string) {
    if (!(await this.confirmedPurge(id)))
      throw new Error("Missing permanent Workspace purge decision");
    return [
      id,
      ...this.ctx.storage.sql
        .exec<{ binding: string }>("SELECT binding FROM issued_bindings")
        .toArray()
        .map((row) => row.binding),
    ];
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

  begin(id: string, operation: string, actor: string | null, subject?: string, observed = "1") {
    return this.ctx.blockConcurrencyWhile(async () => {
      const last = await this.latest(id);
      if (
        operation !== "create" &&
        operation !== "baseline" &&
        operation !== "purge" &&
        operation !== "reviewedRepair"
      ) {
        const route = await recoverWorkspace(
          this.ctx.storage,
          this.env,
          id,
          { type: "status" },
          async () => null,
        );
        if (route?.phase !== "open" || String(route.recoveryGeneration) !== observed) return null;
      }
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
      if (grants && (operation === "baseline" || operation === "create"))
        await initializeRecovery(this.ctx.storage, id);
      await this.append(id, last, { event: "commit", token, operation, subject, actor, state });
    });
  }
}
