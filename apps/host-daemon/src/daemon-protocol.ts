import { environmentHello } from "@sigo/environment/contract";
import type { CoreSessions } from "@sigo/environment/server";
import type { loadRelayIdentity } from "@sigo/environment/server";

import { CLI_AGENT_FEATURE, REMOTE_AGENT_ADMISSION_FEATURE } from "./cli-agent-contract.ts";
import {
  CLI_TERMINAL_ATTACH_FEATURE,
  CLI_TERMINAL_ATTACH_WRITE_FEATURE,
} from "./cli-terminal-attach-contract.ts";
import { CLI_TERMINAL_WRITE_FEATURE } from "./cli-terminal-write-contract.ts";
import { CLI_WORKBENCH_FEATURE, type CliWorkbenchOperation } from "./cli-workbench-contract.ts";
import { readCliWorkbench } from "./cli-workbench.ts";
import type { HostDaemonOptions } from "./daemon-contract.ts";
import { REMOTE_RUNTIME_UPDATE_FEATURE } from "./remote-computer-contract.ts";
import { createRemoteComputers } from "./remote-computer.ts";
import type { StreamsSupervisor } from "./streams-supervisor.ts";

export interface DaemonProtocolOptions {
  readonly options: HostDaemonOptions;
  readonly environmentId: string;
  readonly stateDirectory: string;
  readonly coreSessions: CoreSessions;
  readonly identity: Awaited<ReturnType<typeof loadRelayIdentity>>;
  readonly shutdown: AbortSignal;
  readonly fixedSockets: string[] | undefined;
  readonly getStreamsSupervisor: () => StreamsSupervisor | undefined;
}

/** Protocol hello, worker config, and the Remote computer call facade. */
export interface DaemonProtocol {
  readonly workerConfig: import("./worker-transport.ts").WorkerConfig;
  readonly protocol: ReturnType<typeof environmentHello>;
  readonly allowTerminalWrites: () => boolean;
  readonly remoteComputer: ReturnType<typeof createRemoteComputers>;
  readonly ownerWorkbench: (
    operation: CliWorkbenchOperation,
    signal: AbortSignal,
  ) => Promise<import("./cli-workbench-contract.ts").CliWorkbenchReply>;
}

export function createDaemonProtocol(deps: DaemonProtocolOptions): DaemonProtocol {
  const { options, environmentId, stateDirectory, coreSessions, identity, fixedSockets } = deps;
  const shutdown = { signal: deps.shutdown };
  const getStreamsSupervisor = deps.getStreamsSupervisor;

  const workerConfig = {
    stateDirectory,
    environmentId,
    ...(fixedSockets && { coreSockets: fixedSockets }),
    ...(options.serviceOrigin && { serviceOrigin: options.serviceOrigin.href }),
  };
  const protocol = environmentHello(options.appVersion ?? "0.0.0");
  protocol.features.push(CLI_WORKBENCH_FEATURE);
  const ownerWorkbench = (operation: CliWorkbenchOperation, signal: AbortSignal) =>
    readCliWorkbench(
      coreSessions,
      environmentId,
      operation,
      AbortSignal.any([signal, shutdown.signal]),
      true,
    );
  protocol.features.push(
    CLI_AGENT_FEATURE,
    REMOTE_AGENT_ADMISSION_FEATURE,
    CLI_TERMINAL_ATTACH_FEATURE,
    CLI_TERMINAL_WRITE_FEATURE,
  );
  const allowTerminalWrites = () => options.allowRemoteWrites === true;
  if (allowTerminalWrites()) protocol.features.push(CLI_TERMINAL_ATTACH_WRITE_FEATURE);
  if (options.updateRuntime) protocol.features.push(REMOTE_RUNTIME_UPDATE_FEATURE);
  const remoteComputer = createRemoteComputers({
    stateDirectory,
    environmentId,
    identity,
    version: () =>
      getStreamsSupervisor()
        ? (getStreamsSupervisor()!.appVersion ?? protocol.appVersion)
        : protocol.appVersion,
    allowWrites: options.allowRemoteWrites === true,
    shutdown: shutdown.signal,
  });

  return {
    workerConfig,
    protocol,
    allowTerminalWrites,
    remoteComputer,
    ownerWorkbench,
  };
}
