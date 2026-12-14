import {
  CoreRpcError,
  CoreSessionError,
  isCoreRpcTimeout,
  readSessionDirectory,
  readSessionTerminal,
  type CoreRpcSession,
} from "@sigo/hc-rpc";

import type { EnvironmentProjectionContext } from "./environment-projection-context.ts";
import {
  coreDirectoryReplySchema,
  coreRawTerminalSchema,
  mergeRawTerminal,
  normalizeRawTerminal,
  parseMachines,
  parseRawTerminals,
  projectTerminal,
  sameProjectedTerminal,
  type ProjectedLocalCore,
} from "./environment-projection-types.ts";

export async function supplementDirectory(
  context: EnvironmentProjectionContext,
  core: ProjectedLocalCore,
  session: CoreRpcSession,
  startSnapGen: number,
  startSeq: number,
  signal: AbortSignal | undefined,
  rethrowFatal: boolean,
): Promise<void> {
  const callStartedAt = context.now();
  try {
    const reply = await readSessionDirectory(session, {
      finished: true,
      timeoutMs: context.supplementaryTimeoutMs,
      ...(signal && { signal }),
    });
    if (
      context.closed ||
      context.cores.get(core.path) !== core ||
      core.snapshotGeneration !== startSnapGen ||
      context.manager.getOpenSession(core.path) !== session
    ) {
      return;
    }

    const parsed = coreDirectoryReplySchema.safeParse(reply);
    if (!parsed.success) return;

    if (!core.pendingMachineVerify) {
      context.snapshotOnlineMachineTerminals(core);
    }
    const nextMachines = parseMachines(parsed.data.machines);
    let machinesChanged = false;
    if (context.hostSyncListeners.size > 0) {
      // When MachineTargetProjection is attached, route through permanent identity verification and state machine instead of raw overwrite.
      context.emitHostSync({
        path: core.path,
        coreId: core.coreId,
        reason: "resync",
        fallbackMachines: nextMachines,
      });
    } else {
      machinesChanged = JSON.stringify(core.machines) !== JSON.stringify(nextMachines);
      if (machinesChanged) {
        core.machines = nextMachines;
      }
    }

    let terminalsChanged = false;
    const seenAddresses = new Set<string>();
    for (const raw of parseRawTerminals(parsed.data.terminals ?? [])) {
      if (context.isBlockedAddress(core, raw.address)) continue;
      seenAddresses.add(raw.address);
      // Anti-resurrection: if a removed event arrived after this query started, never resurrect it from a stale supplementary read.
      const removedAt = core.deletedSeq.get(raw.address);
      if (removedAt !== undefined && removedAt > startSeq) continue;

      const existing = core.terminals.get(raw.address);
      // Anti-overwrite: if a newer event updated this entry after this query started, keep the newer event fact instead of overwriting with stale read data.
      if (existing && existing.seq > startSeq) continue;

      const merged = mergeRawTerminal(existing?.raw, raw);
      if (
        !existing ||
        !sameProjectedTerminal(
          projectTerminal(existing.raw, existing.raw.address, context.resolveProgram),
          projectTerminal(merged, merged.address, context.resolveProgram),
        )
      ) {
        terminalsChanged = true;
      }
      core.terminals.set(raw.address, { raw: merged, seq: existing?.seq ?? startSeq });
    }

    // Prune stale terminals missing from the full supplementary read with seq <= startSeq (reconciles exited/removed terminals after machine recovery);
    // entries created or updated by live events after the query started (seq > startSeq) are preserved.
    for (const [address, existing] of core.terminals.entries()) {
      if (seenAddresses.has(address)) continue;
      if (existing.seq > startSeq) continue;
      context.clearTitleThrottle(core, address);
      core.terminals.delete(address);
      terminalsChanged = true;
    }

    const wasDegraded = core.status.freshness !== "fresh";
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

    if (machinesChanged || terminalsChanged) {
      context.emitSnapshot("resync");
      context.emitDelta(core, "snapshot");
      if (machinesChanged) {
        context.emitMachineDocsInvalidated(core, "resync");
      }
    } else if (wasDegraded) {
      context.emitStatus();
    }
  } catch (error) {
    if (signal?.aborted) {
      if (rethrowFatal) throw error;
      return;
    }
    if (
      context.closed ||
      context.cores.get(core.path) !== core ||
      core.snapshotGeneration !== startSnapGen
    ) {
      return;
    }

    const transient = isCoreRpcTimeout(error) || error instanceof CoreRpcError;
    if (transient && session.state === "open") {
      const durationMs =
        error instanceof CoreSessionError && error.durationMs !== undefined
          ? error.durationMs
          : context.now() - callStartedAt;
      const code =
        error instanceof CoreSessionError
          ? error.code
          : typeof error.kind === "string"
            ? error.kind
            : "rpc_error";
      context.emitDiagnostic({
        kind: "degraded",
        scope: "local_core",
        stage: "rpc",
        code,
        outcome: "stale",
        sockets: [core.path],
        durationMs,
        generation: session.generation,
      });
      const alive = await verifySessionAlive(session, callStartedAt, signal);
      if (
        alive &&
        session.state === "open" &&
        context.manager.getOpenSession(core.path) === session
      ) {
        const updated = context.manager.updateProjectionFreshness(core.path, "stale", {
          errorStage: error instanceof CoreSessionError ? error.stage : "rpc",
          errorCode: code,
        });
        if (updated) core.status = updated;
        return;
      }
    }

    if (rethrowFatal) throw error;
  }
}

export async function supplementTerminal(
  context: EnvironmentProjectionContext,
  core: ProjectedLocalCore,
  session: CoreRpcSession,
  address: string,
  startSnapGen: number,
  startSeq: number,
): Promise<void> {
  try {
    const rawReply = await readSessionTerminal(session, address);
    if (
      context.closed ||
      context.cores.get(core.path) !== core ||
      core.snapshotGeneration !== startSnapGen ||
      context.manager.getOpenSession(core.path) !== session
    ) {
      return;
    }

    // Deletion tombstone check: if a removed event arrived during the query, never resurrect.
    const removedAt = core.deletedSeq.get(address);
    if (removedAt !== undefined && removedAt > startSeq) return;

    const existing = core.terminals.get(address);
    // Concurrent update protection: if a newer event landed during the query, never overwrite with stale query data.
    if (existing && existing.seq > startSeq) return;

    if (rawReply === undefined) {
      if (existing) {
        context.clearTitleThrottle(core, address);
        core.terminals.delete(address);
        context.emitTerminalRemove(core, address);
        context.emitDelta(core, "event", address, "removed");
      }
      return;
    }

    const parsed = coreRawTerminalSchema.safeParse(rawReply);
    if (!parsed.success) return;
    const merged = mergeRawTerminal(existing?.raw, normalizeRawTerminal(parsed.data));
    core.terminals.set(address, { raw: merged, seq: existing?.seq ?? startSeq });
    context.emitTerminalUpsert(core, merged);
    context.emitDelta(core, "event", address, "supplement");
  } catch {
    // Single-terminal supplementary read failure does not disrupt the main event stream.
  }
}

async function verifySessionAlive(
  session: CoreRpcSession,
  sinceAt: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (session.lastActivityAt > sinceAt && session.state === "open") return true;
  try {
    await session.probeNow("manual", signal);
    return session.state === "open";
  } catch {
    return false;
  }
}
