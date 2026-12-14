import { AccessUnavailable } from "./access-authority.ts";
import type { AccessSupervisor, PreparedAccess } from "./access-supervisor.ts";
import { RelayUnavailable, type PreparedRelay, type RelaySupervisor } from "./relay-supervisor.ts";
import type { PreparedStreams, StreamsSupervisor } from "./streams-supervisor.ts";
import type { WorkerProcess } from "./worker-process.ts";
import type { createReplicaSupervisor } from "./workspace-replica-supervisor.ts";

export interface RuntimeWorkerHandle {
  readonly process: WorkerProcess;
  forwardEvents(): void;
}

class RuntimeSelectionChanged extends Error {}

export interface RuntimeRollForwardDeps {
  readonly target: string;
  readonly previous: RuntimeWorkerHandle | undefined;
  readonly lastStorage: string | undefined;
  readonly currentExecutable: () => Promise<string | undefined>;
  readonly prepareRuntime: (executable: string) => Promise<RuntimeWorkerHandle>;
  readonly activateRuntime: (worker: RuntimeWorkerHandle) => Promise<void>;
  readonly publishRuntime: (worker: RuntimeWorkerHandle) => void;
  readonly detachActiveRuntime: () => void;
  readonly startRuntimeFallback: () => Promise<void>;
  readonly markExecutablePromoted: (executable: string, storage: string) => void;
  readonly markExecutableRejected: (executable: string) => void;
  readonly clearRejectedExecutable: () => void;
  readonly setCutover: (cutover: Promise<void> | undefined) => void;
  readonly streams: StreamsSupervisor;
  readonly access: Pick<AccessSupervisor, "prepareUpgrade">;
  readonly relay: Pick<RelaySupervisor, "prepare">;
  readonly replica: ReturnType<typeof createReplicaSupervisor> | undefined;
  readonly log: (message: string) => void;
}

/**
 * Promote a newly selected worker executable across Streams, Access, Relay, Replica, and Runtime.
 * Works both when Runtime is actively serving (quiesce -> activate -> publish) and when Runtime
 * is idle/stopped (validate candidate Runtime health/storage, upgrade resident workers, and record
 * the new executable for the next on-demand Runtime wake).
 */
export async function rollForwardWorkers(deps: RuntimeRollForwardDeps): Promise<void> {
  const { target, previous, replica, log } = deps;
  const roles = replica ? "Runtime, Streams, Access, and Replica" : "Runtime, Streams, and Access";
  log(`Checking the candidate ${roles} workers and Relay readiness.`);

  let candidate: RuntimeWorkerHandle | undefined;
  let candidateStreams: PreparedStreams | undefined;
  let candidateAccess: PreparedAccess | undefined;
  let candidateReplica: WorkerProcess | undefined;
  let candidateRelay: PreparedRelay | undefined;
  const previousReplica = replica?.current;
  let transferring = false;
  let releaseCutover: (() => void) | undefined;

  try {
    candidate = await deps.prepareRuntime(target);
    const baselineStorage = previous?.process.health.storage ?? deps.lastStorage;
    if (baselineStorage !== undefined && candidate.process.health.storage !== baselineStorage) {
      throw new Error(
        "The Runtime schema changed and requires a new installed service executable.",
      );
    }
    candidateStreams = await deps.streams.prepare(target);
    candidateAccess = await deps.access.prepareUpgrade(target);
    candidateReplica = await replica?.prepare(target);
    candidateRelay = await deps.relay.prepare(target);
    if ((await deps.currentExecutable()) !== target) {
      throw new RuntimeSelectionChanged("The selected runtime changed during readiness.");
    }
    transferring = true;
    deps.setCutover(
      new Promise((resolve) => {
        releaseCutover = resolve;
      }),
    );
    // Stop admission while the old generation drains. The old workers retain their stores until quiesce acknowledges.
    deps.detachActiveRuntime();
    await previous?.process.quiesce();
    await previousReplica?.quiesce();
    if (previous) {
      await deps.activateRuntime(candidate);
    }
    await candidateReplica?.activate();
    await candidateAccess.activate();
    if ((await deps.currentExecutable()) !== target) {
      throw new RuntimeSelectionChanged("The selected runtime changed during activation.");
    }
    // Relay keeps the previous registration until the state owners have activated.
    await candidateRelay?.commit();
    if ((await deps.currentExecutable()) !== target) {
      throw new RuntimeSelectionChanged("The selected runtime changed during Relay commit.");
    }
    candidateAccess.assertReady();
    candidateRelay?.assertReady();
    candidate.process.signal.throwIfAborted();
    candidateReplica?.signal.throwIfAborted();
    candidateStreams.promote();
    candidateAccess.publish();
    if (previous) {
      deps.publishRuntime(candidate);
    } else {
      deps.markExecutablePromoted(target, candidate.process.health.storage);
    }
    if (candidateReplica) replica?.publish(candidateReplica);
    candidateRelay?.publish();
    deps.clearRejectedExecutable();
  } catch (error) {
    if (
      !(
        error instanceof AccessUnavailable ||
        error instanceof RelayUnavailable ||
        error instanceof RuntimeSelectionChanged
      )
    ) {
      deps.markExecutableRejected(target);
    }
    for (const result of await Promise.allSettled([
      candidate?.process.stop(),
      candidateStreams?.dispose(),
      candidateAccess?.rollback(),
      candidateReplica?.stop(),
      candidateRelay?.rollback(),
    ])) {
      if (result.status === "rejected") log(String(result.reason));
    }
    log(
      `Runtime worker upgrade rolled back: ${error instanceof Error ? error.message : String(error)}`,
    );
    if (!transferring) return;
    await Promise.all([
      previous
        ? deps
            .activateRuntime(previous)
            .then(() => deps.publishRuntime(previous))
            .catch(async () => {
              await previous.process.stop();
              await deps.startRuntimeFallback();
            })
        : undefined,
      previousReplica?.signal.aborted
        ? undefined
        : previousReplica?.activate().catch(() => previousReplica.stop()),
    ]);
    return;
  } finally {
    if (releaseCutover) {
      deps.setCutover(undefined);
      releaseCutover();
    }
  }

  log(`Promoted the candidate ${roles} workers.`);
  for (const result of await Promise.allSettled([
    previous ? previous.process.stop() : candidate?.process.stop(),
    candidateAccess?.retire(),
    previousReplica?.stop(),
    candidateRelay?.retire(),
  ])) {
    if (result.status === "rejected") log(String(result.reason));
  }
}
