import type { DownstreamRecord, InputRejection, UpstreamRecord } from "@sigo/terminals/contract";
import type { TerminalControl } from "@sigo/terminals/server";

import { MountImages, openImageLanding, type OpenImageLanding } from "./terminal-data-images.ts";
import type { Mount } from "./terminal-mount.ts";
import type { TerminalOutputScheduler } from "./terminal-output-scheduler.ts";
import type { WorkbenchAccess } from "./workbench.ts";

/** Shared ports the mount input handlers need from the owning data channel. */
export interface MountInputContext {
  readonly access: WorkbenchAccess;
  readonly scheduler: TerminalOutputScheduler;
  readonly mounts: Map<number, Mount>;
  readonly openImageLanding: OpenImageLanding | undefined;
  readonly terminalControl: TerminalControl;
  ended(): boolean;
  send(record: DownstreamRecord): number;
}

/**
 * Program query answer from the client's local VT (SIGO-353): written to core as automatic input only while this mount holds input control at
 * the record's epoch, so observers, suspended background leases, and a previous holder after a handoff are all rejected. Exactly one receipt;
 * it neither marks the mount interactive nor supersedes image pastes, since no person typed it.
 */
export function handleReply(
  ctx: MountInputContext,
  mount: Mount,
  record: Extract<UpstreamRecord, { kind: "reply" }>,
): void {
  const rejection = holdRejection(ctx, mount, record.epoch);
  if (rejection) return rejectInput(ctx, record, rejection);
  const { lease, streamId } = mount;
  if (!lease || !streamId) return rejectInput(ctx, record, "not_held");
  const result = ctx.terminalControl.answer(
    ctx.access.controlScopeId,
    { streamId, ...lease },
    record.data,
  );
  if (result === "accepted")
    ctx.send({ kind: "input_receipt", mountId: mount.id, seq: record.seq, result: "accepted" });
  else
    rejectInput(
      ctx,
      record,
      result === "conflict" ? "not_held" : result === "unknown" ? "outcome_unknown" : "unavailable",
    );
}

/**
 * Write an input record and send a receipt (SIGO-300): exactly one `input_receipt` per record. On rejection,
 * bytes are not written and a reason is included; on stale epoch or not held, the client re-takes and replays
 * in order, while other failures (write failure or mount gone) warn the user that input was not sent.
 */
export function handleInput(
  ctx: MountInputContext,
  mount: Mount,
  record: Extract<UpstreamRecord, { kind: "input" }>,
): void {
  ctx.scheduler.markInteractive(mount.id);
  // Newer user input takes precedence: cancel uncommitted image pastes (ADR-0027).
  mount.images?.supersede();
  const { lease, streamId } = mount;
  if (!lease || !streamId || !ctx.access.mayControl()) return rejectInput(ctx, record, "not_held");
  if (lease.epoch !== record.epoch) return rejectInput(ctx, record, "stale_epoch");
  let writtenAt: number | undefined;
  const result = ctx.terminalControl.input(
    ctx.access.controlScopeId,
    { streamId, ...lease },
    record.data,
    record.trace && !ctx.access.relay
      ? (at) => {
          writtenAt = at;
        }
      : undefined,
  );
  if (result === "accepted")
    ctx.send({
      kind: "input_receipt",
      mountId: mount.id,
      seq: record.seq,
      result: "accepted",
      ...(writtenAt !== undefined && { writtenAt }),
    });
  // conflict: lease is no longer held here or is suspended (moved to background, or another client took over before the epoch reached here).
  // unknown: bytes were handed to core, but the confirmation was lost (SIGO-260); client warns outcome unknown without replaying.
  else
    rejectInput(
      ctx,
      record,
      result === "conflict" ? "not_held" : result === "unknown" ? "outcome_unknown" : "unavailable",
    );
}

/**
 * Image chunks share the input receipt path (review B6): verify epoch and control lease on arrival, replying
 * per chunk. A rejected paste is aborted immediately (no separate `paste` result), and the client re-takes
 * and resends from the start. Accepted chunks proceed asynchronously on the image serial chain without waiting for landing.
 */
export function handleImageChunk(
  ctx: MountInputContext,
  mount: Mount,
  record: Extract<UpstreamRecord, { kind: "image" }>,
): void {
  ctx.scheduler.markInteractive(mount.id);
  const rejection = holdRejection(ctx, mount, record.epoch);
  if (rejection) {
    mount.images?.drop(record.pasteId);
    return rejectInput(ctx, record, rejection);
  }
  imagesFor(ctx, mount).receive(record);
  ctx.send({ kind: "input_receipt", mountId: mount.id, seq: record.seq, result: "accepted" });
}

/** Whether writing is allowed at this epoch: `not_held` if no lease or suspended, `stale_epoch` if epoch does not match current lease. */
export function holdRejection(
  ctx: MountInputContext,
  mount: Mount,
  epoch: number,
): InputRejection | undefined {
  const { lease, streamId } = mount;
  if (!lease || !streamId || !ctx.access.mayControl()) return "not_held";
  if (lease.epoch !== epoch) return "stale_epoch";
  return ctx.terminalControl.holds(ctx.access.controlScopeId, {
    streamId,
    ...lease,
  })
    ? undefined
    : "not_held";
}

export function rejectInput(
  ctx: MountInputContext,
  record: { mountId: number; seq: number },
  reason: InputRejection,
): void {
  ctx.send({
    kind: "input_receipt",
    mountId: record.mountId,
    seq: record.seq,
    result: "rejected",
    reason,
  });
}

export function imagesFor(ctx: MountInputContext, mount: Mount): MountImages {
  mount.images ??= new MountImages({
    open: ctx.openImageLanding ?? openImageLanding,
    route: () => mount.route,
    holds: (epoch) => ctx.mounts.get(mount.id) === mount && !holdRejection(ctx, mount, epoch),
    fileStatus: (pasteId, status) => {
      if (ctx.mounts.get(mount.id) === mount)
        ctx.send({ kind: "file_uploaded", mountId: mount.id, pasteId, ...status });
    },
    write: (epoch, bytes) => {
      const { lease, streamId } = mount;
      if (
        ctx.ended() ||
        ctx.mounts.get(mount.id) !== mount ||
        !lease ||
        !streamId ||
        lease.epoch !== epoch ||
        !ctx.access.mayControl()
      )
        return false;
      return (
        ctx.terminalControl.input(ctx.access.controlScopeId, { streamId, ...lease }, bytes) ===
        "accepted"
      );
    },
    reply: (pasteId, result) => {
      if (ctx.mounts.get(mount.id) === mount)
        ctx.send({ kind: "paste", mountId: mount.id, pasteId, result });
    },
  });
  return mount.images;
}
