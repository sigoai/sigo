import {
  CoreRpcError,
  CoreSessionError,
  isCoreRpcTimeout,
  readSessionDirectory,
  type CoreRpcSession,
} from "@sigo/hc-rpc";

import type { LocalCoreStatus } from "../contract.ts";
import type { CoreLogRecordInput } from "./core-log.ts";
import type {
  CachedDirectory,
  ManagedCoreEntry,
  ManagedDirectorySnapshot,
} from "./local-core-manager-types.ts";

export interface DirectoryReadHost {
  readonly directoryTimeoutMs: number;
  ensureEntry(path: string): ManagedCoreEntry;
  ensureSession(entry: ManagedCoreEntry, signal?: AbortSignal): Promise<CoreRpcSession>;
  now(): number;
  cachedFor(
    entry: ManagedCoreEntry,
    coreId: string,
    finished: boolean,
  ): CachedDirectory | undefined;
  emitDiagnostic(event: CoreLogRecordInput): void;
  emitStatusChanged(entry: ManagedCoreEntry, precomputed?: LocalCoreStatus): void;
  toStatus(entry: ManagedCoreEntry): LocalCoreStatus;
  scheduleReconnect(entry: ManagedCoreEntry): void;
  isClosed(): boolean;
}

export async function readManagedDirectory(
  host: DirectoryReadHost,
  path: string,
  options: { signal?: AbortSignal; finished?: boolean } = {},
): Promise<ManagedDirectorySnapshot> {
  const entry = host.ensureEntry(path);
  const session = await host.ensureSession(entry, options.signal);
  const sessionGeneration = session.generation;
  const callStartedAt = host.now();
  const finished = options.finished ?? false;
  try {
    const directory = await readSessionDirectory(session, {
      finished,
      timeoutMs: host.directoryTimeoutMs,
      ...(options.signal && { signal: options.signal }),
    });
    // Reject replies from superseded generations so a newer session cannot be overwritten.
    if (entry.session !== session || entry.generation !== sessionGeneration) {
      throw new CoreSessionError("stream", "closed", {
        method: "terminal.list",
        message: "Stale directory reply from superseded core session generation.",
      });
    }
    const syncedAt = host.now();
    const snapshot: CachedDirectory = {
      coreId: session.coreId,
      coreName: session.coreName,
      directory,
      syncedAt,
    };
    if (finished) entry.lastDirectoryAll = snapshot;
    else entry.lastDirectoryLive = snapshot;
    entry.state = "connected";
    entry.freshness = "fresh";
    entry.lastErrorStage = null;
    entry.lastErrorCode = null;
    const status = host.toStatus(entry);
    host.emitStatusChanged(entry, status);
    return {
      path,
      session,
      coreId: session.coreId,
      coreName: session.coreName,
      directory,
      status,
    };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (entry.session !== session && entry.generation !== sessionGeneration) {
      throw error;
    }

    const cached = host.cachedFor(entry, session.coreId, finished);
    const transientRpcFailure = isCoreRpcTimeout(error) || error instanceof CoreRpcError;

    if (transientRpcFailure && session.state === "open" && cached) {
      const durationMs =
        error instanceof CoreSessionError && error.durationMs !== undefined
          ? error.durationMs
          : host.now() - callStartedAt;
      const code =
        error instanceof CoreSessionError
          ? error.code
          : typeof error.kind === "string"
            ? error.kind
            : "rpc_error";
      host.emitDiagnostic({
        kind: "degraded",
        scope: "local_core",
        stage: "rpc",
        code,
        outcome: "stale",
        sockets: [path],
        durationMs,
        generation: sessionGeneration,
      });

      const alive = await verifySessionAlive(session, callStartedAt, options.signal);
      if (alive && entry.session === session && session.state === "open") {
        entry.state = "connected";
        entry.freshness = "stale";
        entry.lastErrorStage = error instanceof CoreSessionError ? error.stage : "rpc";
        entry.lastErrorCode = code;
        const status = host.toStatus(entry);
        host.emitStatusChanged(entry, status);
        return {
          path,
          session,
          coreId: session.coreId,
          coreName: session.coreName,
          directory: cached.directory,
          status,
        };
      }
    }

    // Non-transient RPC failure or active probe confirmed unreachable: reclaim broken session and enter reconnect state machine.
    if (session.state === "open" && !transientRpcFailure) {
      session.close("Directory read failed on core session.");
    }
    if (entry.session === session && session.state === "closed") {
      entry.session = undefined;
    }
    if (session.state === "closed" && !entry.identityLocked) {
      if (error instanceof CoreSessionError) {
        entry.lastErrorStage = error.stage;
        entry.lastErrorCode = error.code;
      }
      if (entry.hadConnected && !host.isClosed()) {
        host.scheduleReconnect(entry);
      } else {
        entry.state = "unreachable";
        host.emitStatusChanged(entry);
      }
    }
    throw error;
  }
}

async function verifySessionAlive(
  session: CoreRpcSession,
  sinceAt: number,
  signal?: AbortSignal,
): Promise<boolean> {
  // Other replies or notifications on the same session during a slow RPC prove the core process is still alive.
  if (session.lastActivityAt > sinceAt && session.state === "open") {
    return true;
  }
  try {
    await session.probeNow("manual", signal);
    return session.state === "open";
  } catch (error) {
    if (signal?.aborted) throw error;
    return false;
  }
}
