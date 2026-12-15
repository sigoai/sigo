import type { CoreObservationRoute } from "@sigo/environment/server";
import {
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  type DownstreamRecord,
  type TakeResult,
  type TerminalControlEvent,
  type UnmountReason,
} from "@sigo/terminals/contract";
import { TerminalUnavailable } from "@sigo/terminals/server";

import type { TerminalDataChannelOptions } from "./terminal-data-channels.ts";
import { controlRecord, historyFor, type Mount } from "./terminal-mount.ts";
import type { OutputBudget } from "./terminal-output-budget.ts";
import type { TerminalOutputScheduler } from "./terminal-output-scheduler.ts";
import type { WorkbenchAccess } from "./workbench.ts";

/** Ports the mount streaming and control handlers need from the owning data channel. */
export interface MountStreamContext {
  readonly options: TerminalDataChannelOptions;
  readonly access: WorkbenchAccess;
  readonly scheduler: TerminalOutputScheduler;
  readonly mounts: Map<number, Mount>;
  readonly lifetime: AbortSignal;
  budget(): OutputBudget | undefined;
  send(record: DownstreamRecord): number;
}

/**
 * Report the mount's cell pixels and default colors to core on its lease's active stream (SIGO-353); no lease or nothing declared yet
 * means nothing to send. Core pushes a color change to programs only when the background differs, so resending colors is harmless.
 */
export function reportFacts(ctx: MountStreamContext, mount: Mount): void {
  const { lease, streamId, cell, colors } = mount;
  if (!lease || !streamId || (!cell && !colors) || !ctx.access.mayControl()) return;
  ctx.options.terminalControl.facts(
    ctx.access.controlScopeId,
    { streamId, receipt: lease.receipt },
    {
      ...(cell && { cell }),
      ...(colors && {
        fg: hexColor(colors.fg),
        bg: hexColor(colors.bg),
        cursor: hexColor(colors.cursor),
      }),
    },
  );
}

/** Core accepts only `#rrggbb`. */
function hexColor(value: number): string {
  return `#${value.toString(16).padStart(6, "0")}`;
}

export async function streamMount(ctx: MountStreamContext, mount: Mount): Promise<void> {
  const { terminalControl } = ctx.options;
  const signal = AbortSignal.any([ctx.lifetime, mount.controller.signal]);
  // Local VT needs recent history from core before the first paint so scrollback and search show more than one screen (SIGO-287).
  // Replay depth follows the client engine tier: `recent` for visible mounts, `background` for background mounts (review B1);
  // herdr-core empirically retains ~2630 lines, so `recent` covers everything.
  // All mounts of a terminal (on any channel) share its single core stream (ADR-0049 decision 8).
  const history = historyFor(mount);
  const onRoute = (route: CoreObservationRoute) => {
    const previous = mount.route;
    mount.route = route;
    if (previous && (previous.pid !== route.pid || previous.createdMs !== route.createdMs))
      mount.images?.supersede();
  };
  const replay = mount.replay;
  const events =
    replay?.events ??
    terminalControl.observe(
      mount.reference,
      signal,
      onRoute,
      history === undefined ? {} : { history },
    );
  let reason: UnmountReason = "terminal_ended";
  let unwatch: (() => void) | undefined;
  try {
    let next = await events.next();
    if (replay) {
      const route = replay.route();
      if (route) onRoute(route);
    }
    if (!next.done && !signal.aborted) {
      ctx.send({ kind: "mounted", mountId: mount.id });
      if (replay)
        ctx.send({
          kind: "resume_started",
          mountId: mount.id,
          id: replay.cursorId(),
          offset: replay.offset,
          snapshot: replay.snapshot,
        });
      // Confirm mount succeeded on the first event before attaching the control projection: its snapshot immediately follows `mounted`.
      unwatch = terminalControl.watch(
        mount.reference,
        ctx.access.controlScopeId,
        (event) => sendControl(ctx, mount, event),
        ctx.access.holder(),
        mount.visible,
      );
    }
    let syncBurst = 0;
    while (!next.done && !signal.aborted) {
      const event = next.value;
      if (event.kind === "resize") {
        // Flush buffered output for this mount before size change so relative order between `size` and `output` is preserved.
        ctx.scheduler.flushMount(mount.id);
        ctx.scheduler.settle(mount.id);
        ctx.send({ kind: "size", mountId: mount.id, cols: event.cols, rows: event.rows });
      } else {
        const wait = output(ctx, mount.id, event.data, signal);
        if (wait) {
          syncBurst = 0;
          await wait;
        } else {
          syncBurst += 1;
          if (syncBurst >= 16) {
            syncBurst = 0;
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        }
      }
      next = await events.next();
    }
  } catch (error) {
    reason = error instanceof TerminalUnavailable ? "terminal_unavailable" : "core_unavailable";
  } finally {
    unwatch?.();
    mount.settleWatching();
    void events.return(undefined).catch(() => undefined);
  }
  if (signal.aborted || ctx.mounts.get(mount.id) !== mount) return;
  replay?.release(false);
  ctx.scheduler.flushMount(mount.id);
  ctx.scheduler.dropMount(mount.id);
  ctx.mounts.delete(mount.id);
  mount.images?.dispose();
  ctx.send({ kind: "unmounted", mountId: mount.id, reason });
}

/** Terminal bytes go through the output scheduler for micro-batching and priority dequeuing; under a rate budget, deduct quota before direct send (throttles without dropping bytes). */
export function output(
  ctx: MountStreamContext,
  mountId: number,
  data: Uint8Array,
  signal: AbortSignal,
): Promise<void> | undefined {
  if (ctx.budget()) return outputBudgeted(ctx, mountId, data, signal);
  return ctx.scheduler.push(mountId, data, signal);
}

export async function outputBudgeted(
  ctx: MountStreamContext,
  mountId: number,
  data: Uint8Array,
  signal: AbortSignal,
): Promise<void> {
  for (let offset = 0; offset < data.length; offset += MAX_TERMINAL_OUTPUT_CHUNK_BYTES) {
    const chunk = data.subarray(offset, offset + MAX_TERMINAL_OUTPUT_CHUNK_BYTES);
    await ctx.budget()?.take(chunk.length, signal);
    const wait = ctx.scheduler.push(mountId, chunk, signal, { immediate: true });
    if (wait) await wait;
  }
}

/** Control event from TerminalControl -> control record; increments `epoch` on generation change (monotonically assigned by server). */
export function sendControl(
  ctx: MountStreamContext,
  mount: Mount,
  event: TerminalControlEvent,
): void {
  mount.streamId = event.streamId;
  const changed = event.generation !== mount.generation;
  if (changed) {
    mount.generation = event.generation;
    mount.epoch++;
  }
  mount.last = controlRecord(mount, event, 0, "none");
  ctx.send(mount.last);
  if (changed) mount.images?.cancelFiles();
  mount.settleWatching();
}

export function setVisible(ctx: MountStreamContext, mount: Mount, visible: boolean): void {
  if (mount.visible === visible) return;
  mount.visible = visible;
  if (!visible) {
    mount.images?.cancelFiles();
    ctx.scheduler.clearFocus(mount.id);
  }
  ctx.scheduler.setHidden(mount.id, !visible);
  if (mount.streamId)
    ctx.options.terminalControl.setVisibility(
      ctx.access.controlScopeId,
      mount.streamId,
      ++mount.visibilityRevision,
      visible,
    );
}

/**
 * Take control plus RESIZE (ADR-0016 amendment): taking a visible mount acquires attention; taking a
 * background mount only presizes (SIGO-299). Replies with `takeId` and the new epoch on success, or with
 * the outcome and current state on conflict or core unavailability. Never retries automatically.
 */
export async function takeControl(
  ctx: MountStreamContext,
  mount: Mount,
  takeId: number,
  grid: { cols: number; rows: number },
  resume?: true,
): Promise<void> {
  const startedAt = resume ? performance.now() : undefined;
  // Immediate take right after mount (client presizes once layout is ready): wait for control projection so the
  // receipt is not dropped before `control` arrives. If the mount failed earlier, `unmounted` was already sent.
  if (!mount.last) {
    await mount.watching;
    if (ctx.mounts.get(mount.id) !== mount || !mount.last) return;
  }
  const reply = (take: TakeResult) => {
    if (!mount.last || ctx.mounts.get(mount.id) !== mount) return;
    const pending = ctx.send({ ...mount.last, takeId, take });
    if (startedAt !== undefined)
      ctx.options.log?.(
        `Terminal reconnect take replied (mount ${mount.id}, take ${takeId}, ${take}, processing ms ${Math.round(performance.now() - startedAt)}, pending bytes ${pending}).`,
      );
  };
  const { streamId, generation } = mount;
  if (!streamId || !generation || !ctx.access.mayControl()) return reply("unavailable");
  const expected = resume ? mount.replay?.route() : undefined;
  if (
    resume &&
    (!expected || !mount.visible || !mount.replay?.allowsInput() || mount.last.owner === "other")
  )
    return reply("conflict");
  // Take on a background mount is a presize (SIGO-299): updates PTY dimensions with a suspended lease without
  // acquiring attention; an attention-acquiring take reports visible first.
  if (!mount.visible) {
    const presized = await ctx.options.terminalControl.presize(
      ctx.access.controlScopeId,
      { streamId, generation },
      grid,
      ctx.access.holder(),
    );
    if (typeof presized === "string") return reply(presized);
    if (presized.generation !== mount.generation) return reply("conflict");
    mount.lease = { ...presized, epoch: mount.epoch };
    reportFacts(ctx, mount);
    return reply("taken");
  }
  ctx.scheduler.markInteractive(mount.id, false);
  const result = await ctx.options.terminalControl.take(
    ctx.access.controlScopeId,
    // Marking visible may advance generation; take using the current generation.
    { streamId, generation: mount.generation ?? generation },
    grid,
    ctx.access.holder(),
    expected,
  );
  if (typeof result === "string") return reply(result);
  if (result.generation !== mount.generation) return reply("conflict");
  mount.lease = { ...result, epoch: mount.epoch };
  reportFacts(ctx, mount);
  reply("taken");
}
