import { z } from "zod";

import { digest } from "./workspace-grant-state.ts";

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
