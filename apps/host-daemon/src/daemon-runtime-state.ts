import type { HostDaemonHolder } from "@sigo/environment/contract";
import type { CoreSessions } from "@sigo/environment/server";
import type { CoreLog, CoreSource } from "@sigo/environment/server";
import { CoreChoice } from "@sigo/environment/server";
import type { AgentProjection } from "@sigo/terminals/server";

import type { LocalRuntime } from "./http.ts";

export interface DaemonRuntimeStateOptions {
  readonly coreSessions: CoreSessions;
  readonly shutdown: AbortSignal;
  readonly getRuntimeSupervisor: () => { onCoreChanged(): void } | undefined;
  readonly agents: AgentProjection;
  readonly coreLog: CoreLog;
  readonly coreSource: (readOnly?: boolean) => Promise<CoreSource>;
  readonly holder: HostDaemonHolder;
  readonly stateDirectory: string;
}

/** Core stream lifetimes, core switching, local runtime state, and connection-log reporting. */
export interface DaemonRuntimeState {
  watchCore(controller: AbortController): () => void;
  abortCoreStreams(): void;
  switchCore(): void;
  readonly localRuntime: LocalRuntime;
  logDirectoryRead(result: { live: number } | { error: unknown }): void;
}

export function createDaemonRuntimeState(deps: DaemonRuntimeStateOptions): DaemonRuntimeState {
  const { coreSessions, agents, coreLog, coreSource, holder } = deps;
  const shutdown = { signal: deps.shutdown };

  // Requests with open core streams; aborted together on core switch or shutdown.
  const coreStreams = new Set<AbortController>();
  function watchCore(controller: AbortController) {
    if (shutdown.signal.aborted) controller.abort();
    else coreStreams.add(controller);
    return () => {
      coreStreams.delete(controller);
    };
  }
  function abortCoreStreams() {
    for (const controller of coreStreams) controller.abort();
    coreStreams.clear();
  }
  /** Core selection changed: abort streams to the old core, reset managed core sessions, and refresh Agent projection from the new source. */
  function switchCore() {
    abortCoreStreams();
    coreSessions.reset();
    deps.getRuntimeSupervisor()?.onCoreChanged();
    agents.refresh();
  }
  // Local environment runtime state (SIGO-165): exposed to desktop window and local browser via Local owner API.
  const localRuntime: LocalRuntime = {
    core: new CoreChoice({
      stateDirectory: deps.stateDirectory,
      source: coreSource,
      onSelect(socket) {
        coreLog.selected(socket);
        switchCore();
      },
    }),
    coreLog,
    hostDaemon: holder,
  };
  /** Record directory read outcome in the connection log; logging is best-effort and records "no sockets found" if source lookup fails. */
  function logDirectoryRead(result: { live: number } | { error: unknown }) {
    void coreSessions.sockets().then(
      (sockets) => record(sockets),
      () => record([]),
    );
    function record(sockets: readonly string[]) {
      if ("live" in result) coreLog.connected(sockets, result.live);
      else coreLog.unreachable(sockets, result.error);
    }
  }
  return { watchCore, abortCoreStreams, switchCore, localRuntime, logDirectoryRead };
}
