import type { HostDaemonOptions } from "./daemon-contract.ts";
import { createRuntimeSupervisor, type RuntimeSupervisor } from "./runtime-supervisor.ts";
import type { WorkerConfig } from "./worker-transport.ts";

export interface DaemonSupervisorsOptions {
  readonly options: HostDaemonOptions;
  readonly workerConfig: WorkerConfig;
  readonly log: (message: string) => void;
}

/** Independently supervised on-demand Runtime worker; Access, Streams, Relay, and Replica run in-process (ADR-0067, SIGO-769). */
export interface DaemonSupervisors {
  readonly runtimeSupervisor: RuntimeSupervisor | undefined;
}

export function createDaemonSupervisors(deps: DaemonSupervisorsOptions): DaemonSupervisors {
  const runtimeSupervisor =
    deps.options.workers &&
    createRuntimeSupervisor(deps.options.workers, deps.workerConfig, deps.log);

  return { runtimeSupervisor };
}
