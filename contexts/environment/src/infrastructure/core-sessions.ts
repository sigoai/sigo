import {
  CoreIdentityChangedError,
  CoreRpcSession,
  CoreSessionError,
  readSessionDirectory,
} from "@sigo/hc-rpc";

import type { CorePowerEventKind, LocalCoreStatus } from "../contract.ts";
import { buildSessionsFromLocals } from "./core-session-builder.ts";
import {
  LocalCoreStreamPool,
  type AcquireStreamSession,
  type ReachableLocal,
} from "./core-session-transport.ts";
import type { CoreSession, CoreSessionsOptions } from "./core-session-types.ts";
import { environmentName } from "./environment-identity.ts";
import { EnvironmentProjection } from "./environment-projection.ts";
import { LocalCoreSessionManager } from "./local-core-manager.ts";
import { MachineTargetProjection } from "./machine-target-projection.ts";

export * from "./core-session-types.ts";

export {
  CoreIdentityChangedError,
  CoreInputUnavailable,
  CoreProtocolError,
  CoreRpcError,
  CoreSessionError,
  isCoreFailure,
  isWriteOutcomeUnknown,
} from "@sigo/hc-rpc";

/** Extra observe options. `history`: main-screen history lines requested from core to replay before first paint on attach (SIGO-287, used by local VT). */
export interface CoreObserveOptions {
  readonly history?: number;
}
export type {
  CoreFileReadRequest,
  CoreFileReadResult,
  CoreInterruptOutcome,
  CoreMachineExecRequest,
  CoreMachineExecResult,
  CoreRunRequest,
} from "@sigo/hc-rpc";

export class CoreSessions {
  readonly #paths: () => readonly string[] | Promise<readonly string[]>;
  readonly #manager: LocalCoreSessionManager | undefined;
  readonly #streams: LocalCoreStreamPool | undefined;
  readonly #acquireStreamSession: AcquireStreamSession | undefined;
  readonly #unwatchManagerStatus: (() => void) | undefined;
  readonly #projection: EnvironmentProjection | undefined;
  readonly #machines: MachineTargetProjection | undefined;

  constructor(
    paths: readonly string[] | (() => Promise<readonly string[]>),
    options: CoreSessionsOptions = {},
  ) {
    if (typeof paths === "function") this.#paths = paths;
    else {
      const configured = [...paths];
      this.#paths = () => configured;
    }
    this.#manager = options.persistent ? new LocalCoreSessionManager(options) : undefined;
    this.#streams = options.persistent ? new LocalCoreStreamPool() : undefined;
    this.#acquireStreamSession = this.#streams
      ? (path, expectedCoreId, signal) => this.#streams!.acquire(path, expectedCoreId, signal)
      : undefined;
    this.#unwatchManagerStatus = this.#manager?.onStatusChanged((event) => {
      if (event.status.state === "unreachable" || event.status.state === "reconnecting") {
        this.#streams?.dropPath(event.path, "Local core control session disconnected.");
      }
    });
    this.#projection =
      this.#manager && options.environmentId
        ? new EnvironmentProjection({
            environmentId: options.environmentId,
            environmentName: options.environmentName ?? environmentName,
            paths: this.#paths,
            manager: this.#manager,
            ...(options.now && { now: options.now }),
            ...(options.random && { random: options.random }),
            ...(options.onDiagnostic && { onDiagnostic: options.onDiagnostic }),
            ...options.projection,
          })
        : undefined;
    this.#machines =
      this.#manager && this.#projection
        ? new MachineTargetProjection({
            manager: this.#manager,
            projection: this.#projection,
            ...(options.now && { now: options.now }),
            ...(options.onDiagnostic && { onDiagnostic: options.onDiagnostic }),
            ...options.machines,
          })
        : undefined;
  }

  /** Shared live environment projection (available in Host daemon persistent mode; reused by `/api/environment/stream`, Inbox, and layout). */
  get projection(): EnvironmentProjection | undefined {
    return this.#projection;
  }

  /** Unified machine target scheduling and permanent identity verification projection (SIGO-259). */
  get machines(): MachineTargetProjection | undefined {
    return this.#machines;
  }

  /** Currently configured sockets (deduplicated); re-resolves on each call when sourced from a function. */
  async sockets(): Promise<string[]> {
    return [...new Set(await this.#paths())];
  }

  /** Reset managed long-lived sessions and shared event projection (e.g. after switching local core so subsequent requests connect to the new socket). */
  reset(): void {
    this.#machines?.reset();
    this.#projection?.reset();
    this.#streams?.reset();
    this.#manager?.reset();
  }

  /** Close all managed long-lived sessions and shared event projection (called when Host daemon stops). */
  close(): void {
    this.#unwatchManagerStatus?.();
    this.#machines?.close();
    this.#projection?.close();
    this.#streams?.close();
    this.#manager?.close();
  }

  /** Handle system sleep/resume notification: suspend failure counting while sleeping and immediately re-probe managed local core sessions on resume. */
  notifyPower(event: CorePowerEventKind, at?: number): Promise<"suspended" | "probing" | "idle"> {
    if (!this.#manager) return Promise.resolve("idle");
    return this.#manager.notifyPower(event, at);
  }

  /** Query the managed connection status summary for a local core socket. */
  status(path: string): LocalCoreStatus | undefined {
    return this.#manager?.status(path);
  }

  /**
   * Currently reachable targets: one local core per local socket, plus remote cores connected via `hc machine`.
   * When the same remote core is discovered via multiple routes (multiple local sockets or machine names), deduplicate by permanent id,
   * keeping the first occurrence; local cores take priority. `finished`: include finished terminals in the directory (for terminal directory projection).
   */
  async list(
    signal?: AbortSignal,
    options?: { finished?: boolean; refresh?: boolean },
  ): Promise<CoreSession[]> {
    const activePaths = [...new Set(await this.#paths())];
    if (this.#projection) {
      if (options?.refresh) {
        await this.#projection.refresh(signal);
      } else {
        await this.#projection.ensureReady(signal);
      }
      const views = this.#projection.listLocalViews(activePaths);
      if (views.length === 0) {
        throw new CoreSessionError("connect", "connect_failed", {
          message: "No local core socket is available.",
        });
      }
      this.#streams?.prune(activePaths);
      return buildSessionsFromLocals(
        views.map((view) => ({
          path: view.path,
          coreId: view.coreId,
          coreName: view.coreName,
          directory: view.directory,
          rpcSession: view.session,
          status: view.status,
          machineStatuses: view.machineStatuses,
        })),
        this.#acquireStreamSession,
      );
    }

    this.#manager?.prune(activePaths);
    this.#streams?.prune(activePaths);

    const locals = await Promise.allSettled(
      activePaths.map(async (path): Promise<ReachableLocal> => {
        if (this.#manager) {
          const snapshot = await this.#manager.readDirectory(path, {
            ...(signal && { signal }),
            ...(options?.finished !== undefined && { finished: options.finished }),
          });
          return {
            path: snapshot.path,
            coreId: snapshot.coreId,
            coreName: snapshot.coreName,
            directory: snapshot.directory,
            rpcSession: snapshot.session,
            status: snapshot.status,
          };
        }
        const session = await CoreRpcSession.connect(path, { ...(signal && { signal }) });
        try {
          const directory = await readSessionDirectory(session, {
            ...(signal && { signal }),
            ...(options?.finished !== undefined && { finished: options.finished }),
          });
          return {
            path,
            coreId: session.coreId,
            coreName: session.coreName,
            directory,
          };
        } finally {
          session.close();
        }
      }),
    );
    signal?.throwIfAborted();
    const reachable = locals.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    if (!reachable.length) {
      const firstError = locals.find((result) => result.status === "rejected")?.reason;
      if (
        firstError instanceof CoreSessionError ||
        firstError instanceof CoreIdentityChangedError
      ) {
        throw firstError;
      }
      if (firstError instanceof Error) throw firstError;
      throw new CoreSessionError("connect", "connect_failed", {
        message: "No local core socket is available.",
      });
    }
    return buildSessionsFromLocals(reachable, this.#acquireStreamSession);
  }

  async find(coreId: string, signal: AbortSignal): Promise<CoreSession | undefined> {
    if (this.#projection) {
      const activePaths = await this.sockets();
      this.#streams?.prune(activePaths);
      // Prefer locating candidates from the shared live projection; never trigger a full terminal.list.
      const fromViews = (views: ReturnType<EnvironmentProjection["listLocalViews"]>) =>
        buildSessionsFromLocals(
          views.map((view) => ({
            path: view.path,
            coreId: view.coreId,
            coreName: view.coreName,
            directory: view.directory,
            rpcSession: view.session,
            status: view.status,
            machineStatuses: view.machineStatuses,
          })),
          this.#acquireStreamSession,
        ).find((session) => session.coreId === coreId);

      const direct = fromViews(this.#projection.listLocalViews(activePaths));
      if (direct) return direct;

      await this.#projection.ensureReady(signal);
      return fromViews(this.#projection.listLocalViews(activePaths));
    }

    if (this.#manager) {
      const activePaths = await this.sockets();
      this.#manager.prune(activePaths);
      this.#streams?.prune(activePaths);
      // Prefer reusing open long-lived sessions so layout/terminal operations are not blocked by slow directory reads.
      const openLocal = this.#manager.getOpenByCoreId(activePaths, coreId);
      if (openLocal) {
        const [matched] = buildSessionsFromLocals(
          [
            {
              path: openLocal.path,
              coreId: openLocal.coreId,
              coreName: openLocal.coreName,
              directory: openLocal.directory,
              rpcSession: openLocal.session,
              status: openLocal.status,
            },
          ],
          this.#acquireStreamSession,
        );
        if (matched) return matched;
      }
      const openSnapshots = this.#manager.listOpenSnapshots(activePaths);
      if (openSnapshots.length > 0) {
        const openSessions = buildSessionsFromLocals(
          openSnapshots.map((snapshot) => ({
            path: snapshot.path,
            coreId: snapshot.coreId,
            coreName: snapshot.coreName,
            directory: snapshot.directory,
            rpcSession: snapshot.session,
            status: snapshot.status,
          })),
          this.#acquireStreamSession,
        );
        const found = openSessions.find((session) => session.coreId === coreId);
        if (found) return found;
      }
    }
    const sessions = await this.list(signal);
    return sessions.find((session) => session.coreId === coreId);
  }
}
