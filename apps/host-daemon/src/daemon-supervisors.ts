import type { HostDaemonDiagnostics } from "@sigo/environment/contract";

import type { AccessSupervisor } from "./access-supervisor.ts";
import type { deferredBotPushSource } from "./bot-push-alerts.ts";
import type { HostDaemonOptions } from "./daemon-contract.ts";
import type { NativeOperations } from "./daemon-native-operations.ts";
import type { DaemonProtocol } from "./daemon-protocol.ts";
import type { InstanceLock } from "./instance-lock.ts";
import { createRelaySupervisor } from "./relay-supervisor.ts";
import type { RelaySupervisor } from "./relay-supervisor.ts";
import { createRuntimeSupervisor } from "./runtime-supervisor.ts";
import type { RuntimeSupervisor } from "./runtime-supervisor.ts";
import type { StreamChannelRegistration } from "./stream-socket.ts";
import { createStreamsSupervisor } from "./streams-supervisor.ts";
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
  readonly localPort: () => number;
  readonly localOrigin: () => URL;
  readonly tunnelKey: () => string;
  readonly streamRoutes: () => readonly StreamChannelRegistration["route"][];
}

/** Independently supervised Runtime, Streams, and Relay workers (packaged hosts only). */
export interface DaemonSupervisors {
  readonly streamsSupervisor: StreamsSupervisor | undefined;
  readonly relaySupervisor: RelaySupervisor | undefined;
  readonly runtimeSupervisor: RuntimeSupervisor | undefined;
}

export function createDaemonSupervisors(deps: DaemonSupervisorsOptions): DaemonSupervisors {
  const streamsSupervisor =
    deps.options.workers &&
    createStreamsSupervisor({
      config: deps.workerConfig,
      protocol: deps.protocol,
      holder: deps.holder,
      diagnostics: deps.readDiagnostics,
      ownerDevice: deps.native.ownerDevice,
      remoteComputer: deps.native.nativeRemoteComputer,
      ownerWorkbench: deps.native.ownerWorkbench,
      ownerAttach: deps.native.ownerAttach,
      terminalWrite: deps.native.terminalWrite,
      agentCommand: (call, signal, caller) => deps.getAgentCommand()(call, signal, caller),
      log: deps.log,
    });
  const relaySupervisor =
    deps.options.workers &&
    createRelaySupervisor({
      executable: deps.options.workers?.executable ?? "",
      config: deps.workerConfig,
      activation: () => ({
        service: deps.serviceOrigin()?.origin,
        port: deps.localPort(),
        tunnelKey: deps.tunnelKey(),
        streamRoutes: deps.streamRoutes(),
      }),
      log: deps.log,
      onReady: deps.onRelayReady,
      onFrame: deps.onRelayControl,
    });
  const runtimeSupervisor =
    deps.options.workers &&
    streamsSupervisor &&
    deps.accessSupervisor &&
    relaySupervisor &&
    createRuntimeSupervisor(
      deps.options.workers,
      deps.workerConfig,
      deps.log,
      streamsSupervisor,
      deps.accessSupervisor,
      relaySupervisor,
    );

  return { streamsSupervisor, relaySupervisor, runtimeSupervisor };
}
