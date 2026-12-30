import { z } from "zod";

import { digest, isBaseline } from "./workspace-grant-state.ts";
import { initializeRecovery } from "./workspace-recovery.ts";
import { erasedAccounts } from "./workspace-redaction.ts";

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

export function fingerprint(id: string, previous: string, row: Omit<RecordRow, "hash">) {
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

export class WorkspaceGrantLog {
  private readonly ctx: DurableObjectState;
  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS issued_bindings(binding TEXT PRIMARY KEY)");
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS active_work(ticket TEXT PRIMARY KEY,binding TEXT,room TEXT)",
    );
    if (
      !ctx.storage.sql
        .exec("PRAGMA table_info(active_work)")
        .toArray()
        .some((row) => row.name === "binding")
    )
      ctx.storage.transactionSync(() => {
        ctx.storage.sql.exec("ALTER TABLE active_work ADD COLUMN binding TEXT");
        ctx.storage.sql.exec("ALTER TABLE active_work ADD COLUMN room TEXT");
      });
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
  async backupCut(id: string, hash?: string, revision = 0) {
    if (this.ctx.id.name !== id) throw new Error("Wrong Workspace journal");
    const cut = await this.ctx.storage.get<{ seq: number; decidedAt: number }>("account-erasure");
    const last = await this.latest(id);
    if (hash) {
      if (
        !last ||
        last.state === "null" ||
        (last.operation === "purge" && last.event === "intent") ||
        (cut?.seq ?? 0) !== revision ||
        !this.ctx.storage.sql
          .exec("SELECT 1 FROM grant_log WHERE hash=? AND event='commit'", hash)
          .toArray().length
      )
        throw new Error("Workspace recovery point revoked");
    }
    if (!cut || hash) return null;
    if (!last || last.seq < cut.seq) throw new Error("Unconfirmed Account erasure");
    return {
      ...cut,
      actors: erasedAccounts(this.ctx.storage.sql),
      bindings: this.bindings(id),
    };
  }
  bindings(id: string) {
    return [
      id,
      ...this.ctx.storage.sql
        .exec<{ binding: string }>("SELECT binding FROM issued_bindings")
        .toArray()
        .map((row) => row.binding),
    ];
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

  private verified: RecordRow | undefined;
  async latest(id: string, verify = false) {
    if (verify) this.verified = undefined;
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

  async append(id: string, last: RecordRow | undefined, event: Omit<RecordRow, "hash" | "seq">) {
    const seq = (last?.seq ?? 0) + 1;
    const hash = await fingerprint(id, last?.hash ?? "", { seq, ...event });
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      if (
        event.event === "commit" &&
        event.state !== "null" &&
        (event.operation === "create" || isBaseline(event.operation))
      )
        initializeRecovery(this.ctx.storage, id);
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
}
