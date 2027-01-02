import { z } from "zod";

import type { WorkspaceGrantLog } from "./workspace-grant-log.ts";
import { readLedger, type RecoveryBindings } from "./workspace-recovery.ts";
import {
  CAPTURE_LIMIT_MS,
  MissingSourceRoom,
  boundedCapture,
  captureUnderBarrier,
} from "./workspace-store-capture.ts";

const owner = z.strictObject({
  ticket: z.uuid(),
  binding: z.string().min(1),
  room: z.string().nullable(),
});

// Ask the single live owner, including any continuation awaiting the admission
// reply. The absence of a response (or an unknown pre-upgrade owner) is not proof.
export async function reconcileWriters(
  storage: DurableObjectStorage,
  env: RecoveryBindings,
  id: string,
) {
  const sql = storage.sql;
  const rows = owner
    .array()
    .parse(sql.exec("SELECT ticket,binding,room FROM active_work LIMIT 256").toArray());
  await Promise.all(
    rows.map(async ({ ticket, binding, room }) => {
      if (binding !== id && !binding.startsWith(id + "~")) throw new Error("Wrong writer");
      const writer =
        room === null
          ? env.WORKSPACE_STORE.getByName(binding)
          : env.COLLAB_ROOM.getByName(binding + "/" + room);
      if (!z.boolean().parse(await writer.hasWriter(ticket)))
        sql.exec("DELETE FROM active_work WHERE ticket=?", ticket);
    }),
  );
  return !sql.exec("SELECT 1 FROM active_work LIMIT 1").toArray().length;
}

// Stop new admissions, but leave the journal input gate free for releases,
// roster checks and reservations by existing writers. Never expire a writer.
export class WorkspaceBarrier {
  private draining: Promise<void> | null = null;
  async wait() {
    await this.draining;
  }
  private readonly ctx: DurableObjectState;
  private readonly env: RecoveryBindings;
  private readonly log: WorkspaceGrantLog;
  constructor(ctx: DurableObjectState, env: RecoveryBindings, log: WorkspaceGrantLog) {
    this.ctx = ctx;
    this.env = env;
    this.log = log;
  }
  // Keep admissions and grant changes closed until the conditional R2 write returns.
  withFileFence(
    id: string,
    apply: (cut: NonNullable<Awaited<ReturnType<typeof captureUnderBarrier>>>) => Promise<void>,
  ) {
    if (this.ctx.id.name !== id) throw new Error("Wrong file journal");
    return this.ctx.blockConcurrencyWhile(async () => {
      const cut = await captureUnderBarrier(
        this.ctx.storage,
        this.env,
        this.log,
        id,
        Date.now() + 25000,
      );
      if (!cut || cut.grants.deletedAt !== null) throw new Error("Workspace unavailable");
      await apply(cut);
    });
  }

  preserve(id: string, operationId: string) {
    if (this.ctx.id.name !== id) throw new Error("Wrong recovery journal");
    return this.ctx.blockConcurrencyWhile(() =>
      captureUnderBarrier(this.ctx.storage, this.env, this.log, id, Date.now() + 25000, {
        phase: "frozen",
        operationId,
      }).catch((error: unknown) => {
        if (error instanceof MissingSourceRoom) return { sourceLoss: "missing-room" as const };
        throw error;
      }),
    );
  }

  async capture(id: string, limit?: number) {
    const { ctx, env, log } = this;
    // Only scheduled captures request a deadline. Report their failure to the backup
    // Worker after leaving the input gate, without forwarding arbitrary error text.
    const unavailable = (reason: string) => {
      if (limit !== undefined) throw new Error("Workspace capture stopped while " + reason);
      return null;
    };
    if (this.draining) return unavailable("waiting for another capture");
    const ledger = readLedger(ctx.storage, id);
    if (!ledger) return unavailable("checking the local route");
    await env.WORKSPACE_STORE.getByName(ledger.route.bindingId).releaseRecoverySlices();
    if (this.draining) return unavailable("waiting for another capture");
    let step = "draining active writers";
    const stage = (name: string) => {
      step = name;
    };
    const deadline = Date.now() + (limit ?? CAPTURE_LIMIT_MS);
    let release: (() => void) | undefined;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.draining = promise;
    try {
      const point = await boundedCapture(async (deadline) => {
        while (!(await reconcileWriters(ctx.storage, env, id))) {
          if (Date.now() >= deadline) return null;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        if (Date.now() >= deadline || this.draining !== promise) return null;
        return ctx.blockConcurrencyWhile(() =>
          boundedCapture(
            () => captureUnderBarrier(ctx.storage, env, log, id, deadline, undefined, stage),
            deadline,
            (error) => {
              if (error instanceof MissingSourceRoom) step += " (missing source room)";
              else if (
                error instanceof Error &&
                [
                  "Pending room edit",
                  "Missing room state",
                  "Orphaned Workspace room",
                  "Incomplete Workspace room registry",
                  "Workspace capture identity changed",
                  "Room identity mismatch",
                  "Capture expired",
                ].includes(error.message)
              )
                step += " (" + error.message + ")";
              else step += " (read failed)";
            },
          ),
        );
      }, deadline);
      return point ?? unavailable(step + (Date.now() >= deadline ? " (deadline)" : ""));
    } finally {
      this.draining = null;
      release?.();
    }
  }
}
