import type { CoreEventNotification, CoreRpcSession } from "@sigo/hc-rpc";

import { shownTitle } from "../contract.ts";
import type { EnvironmentProjectionContext } from "./environment-projection-context.ts";
import { supplementDirectory, supplementTerminal } from "./environment-projection-supplement.ts";
import {
  coreRawTerminalSchema,
  docEventDataSchema,
  finishedEventDataSchema,
  foregroundEventDataSchema,
  labelsEventDataSchema,
  normalizeRawTerminal,
  parseRawTerminals,
  projectTerminal,
  sameProjectedTerminal,
  statusEventDataSchema,
  terminalSizeSchema,
  titleEventDataSchema,
  type CoreRawTerminal,
  type ProjectedLocalCore,
  type TitleThrottleEntry,
} from "./environment-projection-types.ts";

export function handleEventNotification(
  context: EnvironmentProjectionContext,
  core: ProjectedLocalCore,
  session: CoreRpcSession,
  notification: CoreEventNotification,
): void {
  if (context.closed || context.cores.get(core.path) !== core) return;
  if (notification.generation !== core.sessionGeneration) return;
  if (notification.kind === "heartbeat") return;

  if (notification.kind === "missed") {
    context.snapshotOnlineMachineTerminals(core);
    if (context.hostSyncListeners.size > 0 && core.machines.length > 0) {
      core.pendingMachineVerify = true;
    }
    core.snapshotGeneration += 1;
    core.seq = notification.seq;
    context.clearAllTitleThrottles(core);
    core.deletedSeq.clear();
    core.terminals.clear();
    for (const raw of parseRawTerminals(notification.terminals)) {
      if (context.isBlockedAddress(core, raw.address)) continue;
      core.terminals.set(raw.address, { raw, seq: notification.seq });
    }
    const syncedAt = context.now();
    context.suppressStatusEmit = true;
    try {
      const updatedStatus = context.manager.updateProjectionFreshness(core.path, "fresh", {
        syncedAt,
        errorStage: null,
        errorCode: null,
      });
      if (updatedStatus) core.status = updatedStatus;
    } finally {
      context.suppressStatusEmit = false;
    }

    context.emitSnapshot("missed");
    context.emitDelta(core, "missed");
    context.emitCoreAndMachineDocsInvalidated(core, "missed");
    context.emitHostSync({
      path: core.path,
      coreId: core.coreId,
      reason: "missed",
    });

    const snapGen = core.snapshotGeneration;
    const startSeq = core.seq;
    void supplementDirectory(context, core, session, snapGen, startSeq, undefined, false).catch(
      () => undefined,
    );
    return;
  }

  // Strict monotonic sequence filter: ignore duplicate or late events with seq <= current seq.
  if (notification.seq <= core.seq) return;
  core.seq = notification.seq;

  if (notification.type === "doc") {
    const parsed = docEventDataSchema.safeParse(notification.data);
    if (parsed.success) {
      context.emitDocInvalidated({
        coreId: core.coreId,
        docName: parsed.data.name,
        ...(parsed.data.version !== undefined && { version: parsed.data.version }),
        reason: "event",
      });
    }
    return;
  }

  const address = notification.terminal;
  if (!address) return;
  if (context.isBlockedAddress(core, address)) return;
  const slash = address.indexOf("/");
  if (slash > 0) {
    const machineName = address.slice(0, slash);
    if (!core.machines.some((machine) => machine.name === machineName)) {
      context.emitHostSync({ path: core.path, coreId: core.coreId, reason: "event" });
    }
  }

  if (notification.type === "size") {
    const grid = terminalSizeSchema.safeParse(notification.data);
    const resolved = context.resolveTarget(core, address);
    if (!grid.success || !resolved) return;
    for (const listener of context.sizeListeners)
      listener({ coreId: resolved.coreId, address: resolved.localAddress, ...grid.data });
    return;
  }

  if (notification.type === "created") {
    const parsed = coreRawTerminalSchema.safeParse(notification.data);
    if (!parsed.success) {
      void supplementTerminal(
        context,
        core,
        session,
        address,
        core.snapshotGeneration,
        notification.seq,
      );
      return;
    }
    const raw = normalizeRawTerminal(parsed.data);
    const tombstone = core.deletedSeq.get(raw.address);
    if (tombstone !== undefined && tombstone >= notification.seq) return;
    context.clearTitleThrottle(core, raw.address);
    core.terminals.set(raw.address, { raw, seq: notification.seq });
    context.emitTerminalUpsert(core, raw);
    context.emitDelta(core, "event", raw.address, "created");
    return;
  }

  if (notification.type === "removed") {
    context.clearTitleThrottle(core, address);
    core.deletedSeq.set(address, notification.seq);
    const existed = core.terminals.delete(address);
    if (existed) {
      context.emitTerminalRemove(core, address);
      context.emitDelta(core, "event", address, "removed");
    }
    return;
  }

  if (notification.type === "finished" || notification.type === "exited") {
    const pendingTitle = context.clearTitleThrottle(core, address);
    const details = finishedEventDataSchema.safeParse(notification.data);
    const existing = core.terminals.get(address);
    if (existing) {
      const updated: CoreRawTerminal = {
        ...existing.raw,
        ...(pendingTitle !== undefined ? { title: pendingTitle.title } : {}),
        state: "finished",
        ...(details.success && details.data.exit_code !== undefined
          ? { exit_code: details.data.exit_code }
          : {}),
        ...(details.success && details.data.finished_ms !== undefined
          ? { finished_ms: details.data.finished_ms }
          : {}),
      };
      core.terminals.set(address, { raw: updated, seq: notification.seq });
      context.emitTerminalUpsert(core, updated);
      context.emitDelta(core, "event", address, notification.type);
      const missingExitDetails =
        !details.success ||
        (details.data.exit_code === undefined && details.data.finished_ms === undefined);
      if (missingExitDetails) {
        void supplementTerminal(
          context,
          core,
          session,
          address,
          core.snapshotGeneration,
          notification.seq,
        );
      }
    } else {
      // Event refers to a finished terminal missing from the current index: fetch on demand via terminal.get.
      void supplementTerminal(
        context,
        core,
        session,
        address,
        core.snapshotGeneration,
        notification.seq,
      );
    }
    return;
  }

  if (notification.type === "title") {
    const parsed = titleEventDataSchema.safeParse(notification.data);
    const existing = core.terminals.get(address);
    if (parsed.success && existing) {
      const rawTitle = typeof parsed.data === "string" ? parsed.data : parsed.data.title;
      const nextTitle = shownTitle(rawTitle);
      const throttle = core.titleThrottles.get(address);
      if (throttle?.timer !== undefined) {
        throttle.pending = { title: nextTitle, seq: notification.seq };
        return;
      }
      const currentTitle = existing.raw.title ?? "";
      if (nextTitle === currentTitle) {
        existing.seq = Math.max(existing.seq, notification.seq);
        return;
      }
      const updated: CoreRawTerminal = { ...existing.raw, title: nextTitle };
      core.terminals.set(address, { raw: updated, seq: notification.seq });
      context.emitTerminalUpsert(core, updated);
      context.emitDelta(core, "event", address, "title");
      if (context.titleThrottleMs > 0) {
        const entry: TitleThrottleEntry = throttle ?? { timer: undefined, pending: undefined };
        entry.pending = undefined;
        entry.timer = setTimeout(() => {
          context.flushTitleThrottle(core, address);
        }, context.titleThrottleMs);
        core.titleThrottles.set(address, entry);
      }
    }
    return;
  }

  if (notification.type === "labels") {
    const parsed = labelsEventDataSchema.safeParse(notification.data);
    const existing = core.terminals.get(address);
    if (parsed.success && existing) {
      const before = projectTerminal(existing.raw, existing.raw.address, context.resolveProgram);
      const updated: CoreRawTerminal = { ...existing.raw, labels: parsed.data.labels };
      core.terminals.set(address, { raw: updated, seq: notification.seq });
      const after = projectTerminal(updated, updated.address, context.resolveProgram);
      if (!sameProjectedTerminal(before, after)) {
        context.emitTerminalUpsert(core, updated);
      }
      context.emitDelta(core, "event", address, "labels");
    }
    return;
  }

  if (notification.type === "foreground") {
    const parsed = foregroundEventDataSchema.safeParse(notification.data);
    const existing = core.terminals.get(address);
    if (parsed.success && existing) {
      const before = projectTerminal(existing.raw, existing.raw.address, context.resolveProgram);
      const updated: CoreRawTerminal = {
        ...existing.raw,
        foreground: parsed.data ?? null,
      };
      core.terminals.set(address, { raw: updated, seq: notification.seq });
      const after = projectTerminal(updated, updated.address, context.resolveProgram);
      if (!sameProjectedTerminal(before, after)) {
        context.emitTerminalUpsert(core, updated);
      }
      context.emitDelta(core, "event", address, "foreground");
    }
    return;
  }

  if (notification.type === "status") {
    const parsed = statusEventDataSchema.safeParse(notification.data);
    const existing = core.terminals.get(address);
    if (existing) {
      if (parsed.success && "status" in parsed.data) {
        const before = projectTerminal(existing.raw, existing.raw.address, context.resolveProgram);
        const updated: CoreRawTerminal = {
          ...existing.raw,
          status: parsed.data.status ?? null,
        };
        core.terminals.set(address, { raw: updated, seq: notification.seq });
        const after = projectTerminal(updated, updated.address, context.resolveProgram);
        if (!sameProjectedTerminal(before, after)) {
          context.emitTerminalUpsert(core, updated);
        }
      } else {
        existing.seq = notification.seq;
      }
      context.emitDelta(core, "event", address, "status");
    }
    return;
  }

  if (notification.type === "restarted") {
    const existing = core.terminals.get(address);
    if (existing) {
      const updated: CoreRawTerminal = {
        ...existing.raw,
        state: "live",
        exit_code: null,
        finished_ms: null,
      };
      core.terminals.set(address, { raw: updated, seq: notification.seq });
      context.emitTerminalUpsert(core, updated);
      context.emitDelta(core, "event", address, "restarted");
    }
    return;
  }

  // status / turn / keep / lost, etc.: keep the latest seq and notify downstream consumers (such as Inbox).
  const existing = core.terminals.get(address);
  if (existing) {
    existing.seq = notification.seq;
    context.emitDelta(core, "event", address, notification.type);
  }
}
