import type { HostDaemonDiagnostics } from "@sigo/environment/contract";
import type { Carrier } from "@sigo/secure-channel";

import type { AccessSupervisor } from "./access-supervisor.ts";
import type { deferredBotPushSource } from "./bot-push-alerts.ts";
import type { HostDaemonOptions } from "./daemon-contract.ts";
import type { NativeOperations } from "./daemon-native-operations.ts";
import type { DaemonProtocol } from "./daemon-protocol.ts";
import type { InstanceLock } from "./instance-lock.ts";
import type { RelaySupervisor } from "./relay-supervisor.ts";
import { createRuntimeSupervisor } from "./runtime-supervisor.ts";
import type { RuntimeSupervisor } from "./runtime-supervisor.ts";
import type { StreamsSupervisor } from "./streams-supervisor.ts";
import type { WorkerConfig } from "./worker-transport.ts";

export interface DaemonSupervisorsOptions {
  readonly options: HostDaemonOptions;
  readonly workerConfig: WorkerConfig;
  readonly protocol: DaemonProtocol["protocol"];
  readonly holder: InstanceLock["holder"];
  readonly accessSupervisor: AccessSupervisor | undefined;
  readonly botPush: ReturnType<typeof deferredBotPushSource>;
  readonly log: (message: string) => void;
  readonly native: Pick<
    NativeOperations,
    "ownerDevice" | "nativeRemoteComputer" | "ownerAttach" | "terminalWrite"
  > &
    Pick<DaemonProtocol, "ownerWorkbench">;
  readonly getAgentCommand: () => NonNullable<
    import("./protocol-socket.ts").NativeProcedures["agentCommand"]
  >;
  readonly readDiagnostics: () => Promise<HostDaemonDiagnostics>;
  readonly onRelayReady: (sendFrame: (frame: string) => void) => void;
  readonly onRelayControl: (frame: string, sendFrame: (frame: string) => void) => boolean;
  readonly serviceOrigin: () => URL | undefined;
  acceptChannel: (carrier: Carrier, signal: AbortSignal) => Promise<void>;
}

/** Independently supervised on-demand Runtime worker; Streams and Relay run in-process (ADR-0067, SIGO-769). */
export interface DaemonSupervisors {
  readonly streamsSupervisor: StreamsSupervisor | undefined;
  readonly relaySupervisor: RelaySupervisor | undefined;
  readonly runtimeSupervisor: RuntimeSupervisor | undefined;
}

export function createDaemonSupervisors(deps: DaemonSupervisorsOptions): DaemonSupervisors {
  const streamsSupervisor: StreamsSupervisor | undefined = undefined;
  const relaySupervisor: RelaySupervisor | undefined = undefined;
  const runtimeSupervisor =
    deps.options.workers &&
    createRuntimeSupervisor(deps.options.workers, deps.workerConfig, deps.log);

  return { streamsSupervisor, relaySupervisor, runtimeSupervisor };
}
