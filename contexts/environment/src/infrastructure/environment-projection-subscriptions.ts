import {
  computeReconnectDelay,
  CoreRpcError,
  CoreSessionError,
  readSessionDirectory,
  type CoreEventSubscription,
  type CoreRpcSession,
} from "@sigo/hc-rpc";

import type { EnvironmentSnapshotReason, LocalCoreStatus } from "../contract.ts";
import type { EnvironmentProjectionContext } from "./environment-projection-context.ts";
import { handleEventNotification } from "./environment-projection-events.ts";
import { supplementDirectory } from "./environment-projection-supplement.ts";
import {
  coreDirectoryReplySchema,
  parseMachines,
  parseRawTerminals,
  type ProjectedLocalCore,
} from "./environment-projection-types.ts";
import type {
  LocalCoreSessionOpenedEvent,
  LocalCoreStatusChangedEvent,
} from "./local-core-manager.ts";

export async function ensureCoreReady(
  context: EnvironmentProjectionContext,
  path: string,
  signal?: AbortSignal,
): Promise<void> {
  if (context.closed) {
    throw new CoreSessionError("stream", "closed", {
      message: "Environment projection is closed.",
    });
  }
  const existing = context.cores.get(path);
  const open = context.manager.getOpenSession(path);
  if (
    existing?.ready &&
    open &&
    existing.sessionGeneration === open.generation &&
    (existing.subscription?.state === "open" || existing.resubscribeTimer !== undefined)
  ) {
    return;
  }

  const { session, status } = await context.manager.ensureConnected(path, signal);
  const core = ensureCoreEntry(context, path, session, status);
  if (
    core.ready &&
    core.sessionGeneration === session.generation &&
    core.subscription?.state === "open"
  ) {
    return;
  }
  await startSubscription(context, core, session, "initial", signal);
}

export function ensureCoreEntry(
  context: EnvironmentProjectionContext,
  path: string,
  session: CoreRpcSession,
  status: LocalCoreStatus,
): ProjectedLocalCore {
  let core = context.cores.get(path);
  if (!core) {
    core = {
      path,
      coreId: session.coreId,
      coreName: session.coreName,
      sessionGeneration: session.generation,
      snapshotGeneration: 0,
      seq: 0,
      ready: false,
      subscription: undefined,
      subscribing: undefined,
      resubscribeTimer: undefined,
      resubscribeAttempt: 0,
      status,
      terminals: new Map(),
      titleThrottles: new Map(),
      deletedSeq: new Map(),
      machines: [],
      machineStatuses: new Map(),
      blockedMachineNames: new Set(),
      pendingMachineVerify: false,
      staleMachineTerminals: new Map(),
    };
    context.cores.set(path, core);
  }
  return core;
}

export function handleSessionOpened(
  context: EnvironmentProjectionContext,
  event: LocalCoreSessionOpenedEvent,
): void {
  if (context.closed) return;
  const core = context.cores.get(event.path);
  if (!core) return;
  if (core.sessionGeneration === event.session.generation && core.subscription?.state === "open") {
    return;
  }
  // Reconnected to a new-generation session: immediately establish the single logical event subscription on it and resync snapshot.
  void startSubscription(
    context,
    core,
    event.session,
    event.recovered ? "reconnect" : "initial",
  ).catch(() => {
    // Failures schedule backoff resubscribe inside #startSubscription or defer to the session state machine.
  });
}

export function handleStatusChanged(
  context: EnvironmentProjectionContext,
  event: LocalCoreStatusChangedEvent,
): void {
  if (context.closed) return;
  const core = context.cores.get(event.path);
  if (!core) return;
  const previous = core.status;
  core.status = event.status;
  if (!core.ready || context.suppressStatusEmit) return;
  if (
    previous.state === event.status.state &&
    previous.freshness === event.status.freshness &&
    previous.attempt === event.status.attempt &&
    previous.nextRetryAt === event.status.nextRetryAt &&
    previous.lastErrorCode === event.status.lastErrorCode &&
    previous.suspended === event.status.suspended
  ) {
    return;
  }
  context.emitStatus();
}

export async function startSubscription(
  context: EnvironmentProjectionContext,
  core: ProjectedLocalCore,
  session: CoreRpcSession,
  reason: EnvironmentSnapshotReason,
  signal?: AbortSignal,
): Promise<void> {
  if (context.closed || session.state !== "open") return;
  if (core.subscribing && core.sessionGeneration === session.generation) {
    return core.subscribing;
  }

  if (core.resubscribeTimer) {
    clearTimeout(core.resubscribeTimer);
    core.resubscribeTimer = undefined;
  }

  const oldSub = core.subscription;
  core.subscription = undefined;
  oldSub?.close("Replacing core event subscription.");

  core.coreId = session.coreId;
  core.coreName = session.coreName;
  core.sessionGeneration = session.generation;

  const run = (async () => {
    let sub: CoreEventSubscription;
    try {
      // Defer registering synchronous onEvent/onClose until initial snapshot populates terminals, then flush buffered events and close in order;
      // prevents same-chunk deltas from being wiped by terminals.clear() below or same-chunk CLOSE from hitting a TDZ error.
      sub = await session.subscribeEvents({
        timeoutMs: context.supplementaryTimeoutMs,
        idleTimeoutMs: context.eventIdleTimeoutMs,
        ...(signal && { signal }),
      });
    } catch (subscribeError) {
      const unsupportedEvents =
        (subscribeError instanceof CoreSessionError &&
          subscribeError.stage === "rpc" &&
          subscribeError.code === "protocol_error") ||
        subscribeError instanceof CoreRpcError ||
        (subscribeError instanceof Error && subscribeError.message.includes("Missing core event"));
      if (!unsupportedEvents || session.state !== "open" || signal?.aborted) {
        throw subscribeError;
      }
      // Fallback for minimal/legacy cores without events.subscribe: build initial snapshot via a single terminal.list.
      const reply = await readSessionDirectory(session, {
        finished: true,
        timeoutMs: context.supplementaryTimeoutMs,
        ...(signal && { signal }),
      });
      if (context.closed || context.cores.get(core.path) !== core || session.state !== "open") {
        return;
      }
      const parsed = coreDirectoryReplySchema.safeParse(reply);
      context.snapshotOnlineMachineTerminals(core);
      core.snapshotGeneration += 1;
      core.seq = 0;
      context.clearAllTitleThrottles(core);
      core.deletedSeq.clear();
      core.terminals.clear();
      if (parsed.success) {
        const fallbackMachines = parseMachines(parsed.data.machines);
        if (context.hostSyncListeners.size > 0) {
          context.emitHostSync({
            path: core.path,
            coreId: core.coreId,
            reason: reason === "reconnect" ? "reconnect" : "initial",
            fallbackMachines,
          });
        } else {
          core.machines = fallbackMachines;
        }
        for (const raw of parseRawTerminals(parsed.data.terminals ?? [])) {
          if (context.isBlockedAddress(core, raw.address)) continue;
          core.terminals.set(raw.address, { raw, seq: 0 });
        }
      }
      context.generation = Math.max(
        context.generation + (reason === "reconnect" ? 1 : 0),
        session.generation,
      );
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
      core.ready = true;
      context.emitSnapshot(reason);
      context.emitDelta(core, "snapshot");
      context.emitCoreAndMachineDocsInvalidated(core, reason === "resync" ? "resync" : "snapshot");
      return;
    }

    if (context.closed || context.cores.get(core.path) !== core || session.state !== "open") {
      sub.close("Superseded during subscribe.");
      return;
    }

    core.subscription = sub;
    core.resubscribeAttempt = 0;
    context.snapshotOnlineMachineTerminals(core);
    core.snapshotGeneration += 1;
    core.seq = sub.initial.seq;
    context.clearAllTitleThrottles(core);
    core.deletedSeq.clear();
    core.terminals.clear();

    for (const raw of parseRawTerminals(sub.initial.terminals)) {
      if (context.isBlockedAddress(core, raw.address)) continue;
      core.terminals.set(raw.address, { raw, seq: sub.initial.seq });
    }
    context.generation = Math.max(
      context.generation + (reason === "reconnect" ? 1 : 0),
      session.generation,
    );

    // Sync manager freshness first (suppressing the leading status event) so #emitSnapshot below emits everything uniformly.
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
    core.ready = true;

    context.emitSnapshot(reason);
    context.emitDelta(core, "snapshot");
    context.emitCoreAndMachineDocsInvalidated(core, reason === "resync" ? "resync" : "snapshot");
    context.emitHostSync({
      path: core.path,
      coreId: core.coreId,
      reason: reason === "reconnect" ? "reconnect" : reason === "resync" ? "resync" : "initial",
    });

    // Register listeners after initial snapshot lands: flushes same-chunk buffered events in order, then handles same-chunk or later CLOSE (no TDZ).
    sub.onEvent((notification) => handleEventNotification(context, core, session, notification));
    sub.onClose((error) => handleSubscriptionClosed(context, core, session, sub, error));

    // After initial snapshot, run one guarded terminal.list { all: true } to fill in finished terminals and machines omitted from initial snapshot;
    // guarded by (snapshotGeneration, startSeq) and deletion tombstones so concurrent deltas are never overwritten or deleted terminals resurrected.
    if (sub.state === "open") {
      const snapGen = core.snapshotGeneration;
      const startSeq = core.seq;
      void supplementDirectory(context, core, session, snapGen, startSeq, undefined, false).catch(
        () => {
          // Supplementary read timeouts/failures are handled as non-fatal degradation inside #supplementDirectory.
        },
      );
    }
  })();

  core.subscribing = run;
  try {
    await run;
  } catch (error) {
    if (
      !context.closed &&
      context.cores.get(core.path) === core &&
      session.state === "open" &&
      context.manager.getOpenSession(core.path) === session &&
      core.ready
    ) {
      const code =
        error instanceof CoreSessionError
          ? error.code
          : error instanceof CoreRpcError && typeof error.kind === "string"
            ? error.kind
            : "subscribe_failed";
      context.manager.updateProjectionFreshness(core.path, "stale", {
        errorStage: error instanceof CoreSessionError ? error.stage : "rpc",
        errorCode: code,
      });
      scheduleResubscribe(context, core, session);
    }
    throw error;
  } finally {
    if (core.subscribing === run) core.subscribing = undefined;
  }
}

export function handleSubscriptionClosed(
  context: EnvironmentProjectionContext,
  core: ProjectedLocalCore,
  session: CoreRpcSession,
  subscription: CoreEventSubscription,
  error: CoreSessionError,
): void {
  if (context.closed || context.cores.get(core.path) !== core) return;
  if (core.subscription !== subscription) return;
  core.subscription = undefined;

  // Underlying control session already closed (true disconnect): let LocalCoreSessionManager handle reconnect instead of resubscribing here.
  if (session.state !== "open" || context.manager.getOpenSession(core.path) !== session) {
    return;
  }

  // Event stream dropped alone while control session remains open: retain last directory snapshot and mark syncing without declaring core unreachable.
  context.emitDiagnostic({
    kind: "degraded",
    scope: "local_core",
    stage: error.code === "timeout" ? "heartbeat" : "close",
    code: error.code,
    outcome: "stale",
    sockets: [core.path],
    generation: session.generation,
  });
  const status = context.manager.updateProjectionFreshness(core.path, "syncing", {
    errorStage: "stream",
    errorCode: error.code,
  });
  if (status) core.status = status;

  if (error.code === "timeout") {
    // Event channel idle for too long: verify core is still alive via unified active probe; if probing fails, probeNow terminates the session into true disconnect handling.
    void session
      .probeNow("manual")
      .finally(() => {
        if (
          !context.closed &&
          context.cores.get(core.path) === core &&
          session.state === "open" &&
          context.manager.getOpenSession(core.path) === session
        ) {
          scheduleResubscribe(context, core, session);
        }
      })
      .catch(() => {
        // A failed probe closes the session. A probe canceled by suspend leaves it open for resubscribe.
      });
    return;
  }

  scheduleResubscribe(context, core, session);
}

export function scheduleResubscribe(
  context: EnvironmentProjectionContext,
  core: ProjectedLocalCore,
  session: CoreRpcSession,
): void {
  if (
    context.closed ||
    core.resubscribeTimer ||
    core.subscription?.state === "open" ||
    session.state !== "open" ||
    context.manager.getOpenSession(core.path) !== session
  ) {
    return;
  }

  const delay = computeReconnectDelay(core.resubscribeAttempt, {
    baseDelayMs: context.resubscribeBaseDelayMs,
    maxDelayMs: context.resubscribeMaxDelayMs,
    ...(context.random && { random: context.random }),
  });
  core.resubscribeAttempt += 1;
  core.resubscribeTimer = setTimeout(() => {
    core.resubscribeTimer = undefined;
    if (
      context.closed ||
      context.cores.get(core.path) !== core ||
      session.state !== "open" ||
      context.manager.getOpenSession(core.path) !== session
    ) {
      return;
    }
    void startSubscription(context, core, session, "resync").catch(() => {
      // Failures schedule the next backoff resubscribe inside #startSubscription.
    });
  }, delay);
}
