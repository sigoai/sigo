import {
  callSessionDocument,
  CoreIdentityChangedError,
  CoreProtocolError,
  CoreRpcSession,
  CoreSessionError,
  type CoreAttachedInstance,
  type CoreDocumentReply,
  type CoreFileReadRequest,
  type CoreFileReadResult,
  type CoreMachineExecRequest,
  type CoreMachineExecResult,
  type CoreRunRequest,
  execSessionProgram,
  interruptSession,
  isCoreFramedModeUnsupported,
  type CoreInterruptOutcome,
  killSessionTerminal,
  labelSessionTerminal,
  type CoreObserveEvent,
  type Grid,
  type ObserveCoreOptions,
  observeCore,
  type OpenActiveCoreOptions,
  openActiveCore,
  openCoreFileTransfer,
  readSessionDirectory,
  readSessionFile,
  readSessionScreen,
  readSessionTerminal,
  runSessionTerminal,
  sendSessionInput,
} from "@sigo/hc-rpc";
import { z } from "zod";

import {
  coreDisplayName,
  coreMachineSchema,
  type CorePowerEventKind,
  type LocalCoreStatus,
  type MachineTargetStatus,
} from "../contract.ts";
import { environmentName } from "./environment-identity.ts";
import {
  EnvironmentProjection,
  type EnvironmentProjectionOptions,
} from "./environment-projection.ts";
import { LocalCoreSessionManager, type LocalCoreManagerOptions } from "./local-core-manager.ts";
import {
  MachineTargetProjection,
  type MachineTargetProjectionOptions,
} from "./machine-target-projection.ts";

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
  readonly initialGrid?: CoreGrid;
}
export type {
  CoreFileReadRequest,
  CoreFileReadResult,
  CoreInterruptOutcome,
  CoreMachineExecRequest,
  CoreMachineExecResult,
  CoreRunRequest,
} from "@sigo/hc-rpc";

/** PTY grid dimensions, directly reusing the wire shape from hc-rpc. */
export type CoreGrid = Grid;

/** Shared document read/write on a core; return values reuse the wire reply shape from hc-rpc. */
export interface CoreDocuments {
  read(name: string): Promise<unknown>;
  write(name: string, version: number, value: object): Promise<CoreDocumentReply>;
}

/**
 * An `hc machine` target: the remote core's permanent identity, the local core's alias and connection state for it,
 * plus remote execution capability (used by remote repository projection and directory checks to run read-only git).
 */
export type CoreMachineTarget = z.infer<typeof coreMachineSchema> & {
  /** Permanent id of the local core: after a local core restart the remote target remains the same, while remote execution routes through the new core. */
  sourceCoreId: string;
  /** Independent connection state, directory freshness, recovery generation, and identity verification result for this machine target (SIGO-259). */
  targetStatus?: MachineTargetStatus;
  exec(
    request: Omit<CoreMachineExecRequest, "on">,
    signal: AbortSignal,
  ): Promise<CoreMachineExecResult>;
  readFile?(
    request: Omit<CoreFileReadRequest, "on">,
    signal: AbortSignal,
  ): Promise<CoreFileReadResult>;
};

/** Instance and route returned when an observe attach succeeds. */
export interface CoreObservationRoute extends CoreAttachedInstance {
  socket: string;
  coreId: string;
  address: string;
  machine?: { hostCoreId: string; name: string };
}

/** Attach options shared by Observing and active channels: replayed history and the route the attached instance reports. */
function attachOptions(
  options: CoreObserveOptions | undefined,
  onRoute: ((route: CoreObservationRoute) => void) | undefined,
  route: Omit<CoreObservationRoute, keyof CoreAttachedInstance>,
): Pick<ObserveCoreOptions, "history" | "initialGrid" | "onInstance"> {
  return {
    ...(options?.history && { history: options.history }),
    ...(options?.initialGrid && { initialGrid: options.initialGrid }),
    ...(onRoute && { onInstance: (instance) => onRoute({ ...instance, ...route }) }),
  };
}

/** Session entrypoint for a reachable core: directory snapshot, documents, Observing attach, and Take control. */
export interface CoreSession {
  readonly coreId: string;
  /** Socket of a daemon-discovered local core, never a Machine target. */
  readonly socketPath?: string;
  /** Name advertised by the local core during handshake, used to resolve parent terminal references for remote subagents. */
  readonly coreName?: string | undefined;
  /** Display name (socket filename for local core, target name for `hc machine`). */
  readonly name: string;
  /** Undefined for a local core; carries identity, connection state, and remote execution for an `hc machine` target. */
  readonly machine?: CoreMachineTarget;
  /** Connection state and directory freshness of the shared local core session (provided under persistent session management). */
  readonly status?: LocalCoreStatus;
  readonly directory: unknown;
  /** Get fresh terminal facts on this target, bypassing the shared directory cache. */
  readDirectory(signal: AbortSignal, options?: { finished?: boolean }): Promise<unknown>;
  documents(signal: AbortSignal): CoreDocuments;
  observe(
    address: string,
    signal: AbortSignal,
    onRoute?: (route: CoreObservationRoute) => void,
    options?: CoreObserveOptions,
  ): ReturnType<typeof observeCore>;
  /** Facts for a single terminal (`terminal.get`, live or finished); undefined if not found. */
  terminal(address: string, signal: AbortSignal): Promise<unknown>;
  /** Execute a short-lived program on this core target. */
  exec: CoreMachineTarget["exec"];
  /** Start a new terminal and return its address (re-running an exited program or opening a new terminal). */
  run(request: CoreRunRequest, signal: AbortSignal): Promise<string>;
  /** Terminate a terminal and remove it from the directory; used to roll back a newly opened terminal if layout write fails. */
  kill(address: string, signal: AbortSignal): Promise<void>;
  /** Set or clear labels (`key=` clears); clears shared herdr.* labels when parking a Pane. */
  label(
    address: string,
    labels: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<void>;
  /** Current terminal screen text, plus `lines` of history above the screen when greater than 0 (`terminal.read`); undefined if not found. */
  screen(address: string, signal: AbortSignal, lines?: number): Promise<string | undefined>;
  /**
   * Opens an active (takeover/presize) channel sized to `grid`. Its screen output is the terminal's single stream while
   * a lease is held (ADR-0049 decision 8); `history` asks core to replay history first, `onRoute` reports the attached instance.
   */
  openActive(
    address: string,
    grid: CoreGrid,
    signal: AbortSignal,
    onRoute?: (route: CoreObservationRoute) => void,
    options?: CoreObserveOptions,
  ): ReturnType<typeof openActiveCore>;
  /**
   * Send named keys or pasted text + Enter without a viewer; throws `CoreInputUnavailable` if the terminal cannot accept input.
   * `unlessBlocked` text is refused by core (`CoreRpcError` kind `blocked`) while the agent waits on a request.
   */
  input(
    address: string,
    input: { keys: readonly string[] } | { text: string; unlessBlocked?: boolean },
    signal: AbortSignal,
  ): Promise<void>;
  /**
   * Presses the program's own stop key (`terminal.interrupt`) without a viewer and reports whether it stopped working;
   * throws `CoreInputUnavailable` like `input`. Absent on test doubles that never stop anything.
   */
  interrupt?(address: string, signal: AbortSignal): Promise<CoreInterruptOutcome>;
  /**
   * Saves a file next to a live terminal (`terminal.put_*`, cleaned up with the terminal) and returns its path on the
   * terminal's computer, plus the foreground program for quoting; local cores only.
   */
  putFile?(
    address: string,
    name: string,
    bytes: Buffer,
    signal: AbortSignal,
  ): Promise<{ path: string; foreground?: string | undefined } | undefined>;
}

/** Core file RPC requests stay under 64 KiB once encoded, so files go in 32 KiB slices (as terminal image paste). */
const FILE_SLICE_BYTES = 32 * 1024;
const liveTerminalSchema = z.object({
  pid: z.number().int().positive(),
  created_ms: z.number().int().nonnegative(),
});

export interface CoreSessionsOptions extends LocalCoreManagerOptions {
  /** Whether to keep long-lived framed RPC sessions to local cores (enabled in Host daemon runtime; disabled by default for one-shot probes). */
  persistent?: boolean;
  /** Environment id for enabling the shared live environment projection (activates single-subscription shared projection when `persistent: true` and provided). */
  environmentId?: string;
  /** Optional provider for Environment display name (defaults to local hostname). */
  environmentName?: () => string;
  /** Event projection overrides (tests can shorten idle timeout, backoff, and title throttle). */
  projection?: Pick<
    EnvironmentProjectionOptions,
    | "eventIdleTimeoutMs"
    | "resubscribeBaseDelayMs"
    | "resubscribeMaxDelayMs"
    | "supplementaryTimeoutMs"
    | "titleThrottleMs"
    | "resolveProgram"
  >;
  /** Machine target scheduling and identity verification overrides (tests can tune recheck interval or observe identity mismatches). */
  machines?: Pick<
    MachineTargetProjectionOptions,
    "recheckIntervalMs" | "rpcTimeoutMs" | "onIdentityMismatch"
  >;
}

/** Subset of the local core's `terminal.list` used by this layer: terminal addresses and configured machines. */
const coreTerminalsSchema = z.array(z.looseObject({ address: z.string().min(1) })).max(4096);

const freshDirectorySchema = z.object({
  terminals: coreTerminalsSchema,
  machines: z.array(coreMachineSchema).optional(),
});

function readFreshDirectory(
  path: string,
  coreId: string,
  session: CoreRpcSession | undefined,
  signal: AbortSignal,
  options?: { finished?: boolean },
) {
  return withCoreSession(path, coreId, session, signal, async (core) =>
    freshDirectorySchema.parse(
      await readSessionDirectory(core, {
        signal,
        ...(options?.finished !== undefined && { finished: options.finished }),
      }),
    ),
  );
}

function readCoreTargets(directory: unknown): {
  terminals: { address: string }[];
  machines: NonNullable<z.infer<typeof coreMachineSchema>>[];
} {
  if (typeof directory !== "object" || directory === null) return { terminals: [], machines: [] };
  const rawTerminals = "terminals" in directory ? directory.terminals : undefined;
  const terminals = coreTerminalsSchema.safeParse(rawTerminals);
  const rawMachines = "machines" in directory ? directory.machines : undefined;
  const machines = Array.isArray(rawMachines)
    ? rawMachines.flatMap((value) => {
        const parsed = coreMachineSchema.safeParse(value);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  return {
    terminals: terminals.success ? terminals.data : [],
    machines,
  };
}

/**
 * Reuse an open long-lived `CoreRpcSession` for a single control RPC; for non-persistent one-shot probes,
 * establish an ephemeral `CoreRpcSession` on demand and close it immediately afterward (unified on `CoreRpcSession`, no legacy short-connection path).
 */
async function withCoreSession<T>(
  path: string,
  expectedCoreId: string,
  rpcSession: CoreRpcSession | undefined,
  signal: AbortSignal,
  run: (session: CoreRpcSession) => Promise<T>,
): Promise<T> {
  if (rpcSession && rpcSession.state === "open") {
    return run(rpcSession);
  }
  const ephemeral = await CoreRpcSession.connect(path, {
    expectedCoreId,
    signal,
  });
  try {
    return await run(ephemeral);
  } finally {
    ephemeral.close();
  }
}

interface ReachableLocal {
  path: string;
  coreId: string;
  coreName: string | null;
  directory: unknown;
  rpcSession?: CoreRpcSession;
  status?: LocalCoreStatus;
  machineStatuses?: ReadonlyMap<string, MachineTargetStatus>;
}

type AcquireStreamSession = (
  path: string,
  expectedCoreId: string,
  signal: AbortSignal,
) => Promise<CoreRpcSession | undefined>;

interface ManagedStreamEntry {
  readonly path: string;
  readonly coreId: string;
  session: CoreRpcSession | undefined;
  connecting: Promise<CoreRpcSession | undefined> | undefined;
  connectAbort: AbortController | undefined;
}

function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new CoreSessionError("connect", "aborted", { cause: signal.reason }));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new CoreSessionError("connect", "aborted", { cause: signal.reason }));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Dedicated persistent framed stream session pool (1 stream `CoreRpcSession` per local core socket):
 * multiplexes all `observe` and `active`/`presize` `terminal.attach` channels separately from the control/event session
 * so high-bandwidth terminal output never head-of-line blocks control RPCs while keeping local core Unix sockets at 2.
 */
class LocalCoreStreamPool {
  readonly #entries = new Map<string, ManagedStreamEntry>();
  #closed = false;

  acquire(
    path: string,
    expectedCoreId: string,
    signal: AbortSignal,
  ): Promise<CoreRpcSession | undefined> {
    if (this.#closed) {
      return Promise.reject(
        new CoreSessionError("stream", "closed", {
          message: "Local core stream session pool is closed.",
        }),
      );
    }
    if (signal.aborted) {
      return Promise.reject(new CoreSessionError("connect", "aborted", { cause: signal.reason }));
    }

    let entry = this.#entries.get(path);
    if (entry && entry.coreId !== expectedCoreId) {
      this.#disposeEntry(path, entry, "Core identity changed on stream session.");
      entry = undefined;
    }

    if (entry?.session && entry.session.state === "open") {
      return Promise.resolve(entry.session);
    }

    if (!entry) {
      entry = {
        path,
        coreId: expectedCoreId,
        session: undefined,
        connecting: undefined,
        connectAbort: undefined,
      };
      this.#entries.set(path, entry);
    }

    let pending = entry.connecting;
    if (!pending) {
      const currentEntry = entry;
      const controller = new AbortController();
      currentEntry.connectAbort = controller;
      const connecting = CoreRpcSession.connect(path, {
        expectedCoreId,
        requireFramed: true,
        signal: controller.signal,
      })
        .then((session) => {
          if (currentEntry.connecting === connecting) {
            currentEntry.connecting = undefined;
            currentEntry.connectAbort = undefined;
          }
          if (this.#closed || this.#entries.get(path) !== currentEntry) {
            session.close("Stream session superseded during connect.");
            throw new CoreSessionError("stream", "closed");
          }
          currentEntry.session = session;
          session.addCloseListener(() => {
            if (currentEntry.session === session) {
              currentEntry.session = undefined;
            }
          });
          return session;
        })
        .catch((error: unknown) => {
          if (currentEntry.connecting === connecting) {
            currentEntry.connecting = undefined;
            currentEntry.connectAbort = undefined;
          }
          if (isCoreFramedModeUnsupported(error)) {
            return undefined;
          }
          throw error;
        });
      currentEntry.connecting = connecting;
      pending = connecting;
    }

    return raceSignal(pending, signal);
  }

  dropPath(path: string, reason: string): void {
    const entry = this.#entries.get(path);
    if (!entry) return;
    this.#disposeEntry(path, entry, reason);
  }

  prune(activePaths: readonly string[]): void {
    const keep = new Set(activePaths);
    for (const [path, entry] of this.#entries) {
      if (keep.has(path)) continue;
      this.#disposeEntry(path, entry, "Core socket removed from active sources.");
    }
  }

  reset(): void {
    for (const [path, entry] of this.#entries) {
      this.#disposeEntry(path, entry, "Core stream sessions reset.");
    }
  }

  close(): void {
    this.#closed = true;
    this.reset();
  }

  #disposeEntry(path: string, entry: ManagedStreamEntry, reason: string): void {
    if (this.#entries.get(path) === entry) {
      this.#entries.delete(path);
    }
    const connectAbort = entry.connectAbort;
    const session = entry.session;
    entry.connectAbort = undefined;
    entry.connecting = undefined;
    entry.session = undefined;
    connectAbort?.abort();
    session?.close(reason);
  }
}

function buildSessionsFromLocals(
  reachable: readonly ReachableLocal[],
  acquireStreamSession?: AcquireStreamSession,
): CoreSession[] {
  const sessions: CoreSession[] = [];
  const seen = new Set<string>();
  for (const { path, coreId, coreName, directory, rpcSession, status } of reachable) {
    if (seen.has(coreId)) continue;
    seen.add(coreId);
    const { terminals } = readCoreTargets(directory);
    const localDirectory = {
      ...(typeof directory === "object" && directory !== null ? directory : {}),
      terminals: terminals.filter(({ address }) => !address.includes("/")),
    };
    sessions.push(
      localSession(
        path,
        coreId,
        coreName,
        localDirectory,
        rpcSession,
        status,
        acquireStreamSession,
      ),
    );
  }
  type MachineCandidate = {
    order: number;
    path: string;
    localCoreId: string;
    rpcSession?: CoreRpcSession;
    status?: LocalCoreStatus;
    machineStatus?: MachineTargetStatus;
    machine: z.infer<typeof coreMachineSchema>;
    terminals: unknown[];
  };
  // Same remote discovered via multiple routes: deduplicate by permanent id; prefer connected entries with terminals
  // (which may not be first in the directory) so a disconnected entry cannot shadow a healthy target with the same id (SIGO-200 review L6).
  const candidates: MachineCandidate[] = [];
  let order = 0;
  for (const { path, coreId, directory, rpcSession, status, machineStatuses } of reachable) {
    const { terminals, machines } = readCoreTargets(directory);
    for (const machine of machines) {
      if (!machine.name || machine.name.includes("/")) continue;
      const prefix = `${machine.name}/`;
      const machineTerminals = terminals.flatMap((terminal) => {
        if (!terminal.address.startsWith(prefix)) return [];
        return [{ ...terminal, address: terminal.address.slice(prefix.length) }];
      });
      const machineStatus = machineStatuses?.get(machine.id);
      candidates.push({
        order: order++,
        path,
        localCoreId: coreId,
        ...(rpcSession && { rpcSession }),
        ...(status && { status }),
        ...(machineStatus && { machineStatus }),
        machine,
        terminals: machineTerminals,
      });
    }
  }
  const rank = (candidate: MachineCandidate) =>
    (candidate.machineStatus?.state === "identity_mismatch"
      ? 4
      : candidate.machine.state === "connected"
        ? 0
        : 2) + (candidate.terminals.length ? 0 : 1);
  const chosen = new Map<string, MachineCandidate>();
  for (const candidate of candidates) {
    const current = chosen.get(candidate.machine.id);
    if (!current || rank(candidate) < rank(current)) chosen.set(candidate.machine.id, candidate);
  }
  for (const candidate of [...chosen.values()].sort((a, b) => a.order - b.order)) {
    if (seen.has(candidate.machine.id)) continue;
    seen.add(candidate.machine.id);
    sessions.push(
      machineSession(
        candidate.path,
        candidate.localCoreId,
        candidate.machine,
        candidate.terminals,
        candidate.rpcSession,
        candidate.status,
        candidate.machineStatus,
        acquireStreamSession,
      ),
    );
  }
  return sessions;
}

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

function observeWithStreamPool(
  path: string,
  hostCoreId: string,
  targetAddress: string,
  signal: AbortSignal,
  acquireStreamSession: AcquireStreamSession | undefined,
  baseOptions: Omit<ObserveCoreOptions, "streamSession">,
): AsyncGenerator<CoreObserveEvent> {
  if (!acquireStreamSession) {
    return observeCore(path, hostCoreId, targetAddress, signal, baseOptions);
  }
  return (async function* () {
    const streamSession = await acquireStreamSession(path, hostCoreId, signal);
    yield* observeCore(path, hostCoreId, targetAddress, signal, {
      ...baseOptions,
      ...(streamSession && { streamSession }),
    });
  })();
}

async function openActiveWithStreamPool(
  path: string,
  hostCoreId: string,
  targetAddress: string,
  grid: CoreGrid,
  signal: AbortSignal,
  acquireStreamSession: AcquireStreamSession | undefined,
  baseOptions: Omit<OpenActiveCoreOptions, "streamSession">,
) {
  const streamSession = acquireStreamSession
    ? await acquireStreamSession(path, hostCoreId, signal)
    : undefined;
  return openActiveCore(path, hostCoreId, targetAddress, grid, signal, {
    ...baseOptions,
    ...(streamSession && { streamSession }),
  });
}

function localSession(
  path: string,
  coreId: string,
  coreName: string | null,
  directory: unknown,
  rpcSession?: CoreRpcSession,
  status?: LocalCoreStatus,
  acquireStreamSession?: AcquireStreamSession,
): CoreSession {
  return {
    coreId,
    socketPath: path,
    ...(coreName && { coreName }),
    name: coreDisplayName(path),
    ...(status && { status }),
    directory,
    async readDirectory(signal, options) {
      const { terminals } = await readFreshDirectory(path, coreId, rpcSession, signal, options);
      return terminals.filter(({ address }) => !address.includes("/"));
    },
    documents: (signal: AbortSignal) => ({
      async read(name: string) {
        const reply = await withCoreSession(path, coreId, rpcSession, signal, (session) =>
          callSessionDocument(session, "doc.get", { name }, signal),
        );
        if (reply.kind !== "result") throw new CoreProtocolError("Invalid document read reply.");
        return reply.value;
      },
      write(name: string, version: number, value: object) {
        return withCoreSession(path, coreId, rpcSession, signal, (session) =>
          callSessionDocument(session, "doc.set", { name, version, value }, signal),
        );
      },
    }),
    observe: (
      address: string,
      signal: AbortSignal,
      onRoute?: (route: CoreObservationRoute) => void,
      options?: CoreObserveOptions,
    ) =>
      observeWithStreamPool(path, coreId, address, signal, acquireStreamSession, {
        ...(rpcSession && { session: rpcSession }),
        ...attachOptions(options, onRoute, { socket: path, coreId, address }),
      }),
    terminal(address: string, signal: AbortSignal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        readSessionTerminal(session, address, signal),
      );
    },
    exec(request, signal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        execSessionProgram(session, request, signal),
      );
    },
    run(request: CoreRunRequest, signal: AbortSignal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        runSessionTerminal(session, request, signal),
      );
    },
    kill(address: string, signal: AbortSignal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        killSessionTerminal(session, address, signal),
      );
    },
    label(address: string, labels: Readonly<Record<string, string>>, signal: AbortSignal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        labelSessionTerminal(session, address, labels, signal),
      );
    },
    screen(address: string, signal: AbortSignal, lines?: number) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        readSessionScreen(session, address, signal, lines),
      );
    },
    openActive: (address, grid, signal, onRoute, options) =>
      openActiveWithStreamPool(
        path,
        coreId,
        address,
        grid,
        signal,
        acquireStreamSession,
        attachOptions(options, onRoute, { socket: path, coreId, address }),
      ),
    input(address, input, signal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        sendSessionInput(session, address, input, signal),
      );
    },
    interrupt(address, signal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        interruptSession(session, address, signal),
      );
    },
    async putFile(address, name, bytes, signal) {
      const facts = await withCoreSession(path, coreId, rpcSession, signal, (session) =>
        readSessionTerminal(session, address, signal),
      );
      const live = liveTerminalSchema.safeParse(facts);
      if (!live.success) return undefined;
      // The transfer checks the terminal is still this instance before it writes anything.
      const instance = { pid: live.data.pid, createdMs: live.data.created_ms };
      const file = await openCoreFileTransfer(
        path,
        coreId,
        address,
        name,
        bytes.length,
        instance,
        signal,
      );
      try {
        for (let offset = 0; offset < bytes.length; offset += FILE_SLICE_BYTES)
          await file.chunk(offset, bytes.subarray(offset, offset + FILE_SLICE_BYTES));
        return await file.finish();
      } finally {
        file.close();
      }
    },
  };
}

/**
 * Session for a remote machine: adds the `machine/` prefix to all terminal addresses in this layer before forwarding to core,
 * and strips it again on directory reads and events. Document reads/writes carry `on`; machine target document push is driven by
 * shared event-source invalidation supplemented with low-frequency rechecks for external writes.
 */
function machineSession(
  path: string,
  localCoreId: string,
  machine: z.infer<typeof coreMachineSchema>,
  terminals: readonly unknown[],
  rpcSession?: CoreRpcSession,
  status?: LocalCoreStatus,
  machineStatus?: MachineTargetStatus,
  acquireStreamSession?: AcquireStreamSession,
): CoreSession {
  const prefix = `${machine.name}/`;
  const address = (terminal: string) => `${prefix}${terminal}`;
  const machineRoute = (terminal: string) => ({
    socket: path,
    coreId: machine.id,
    address: terminal,
    machine: { hostCoreId: localCoreId, name: machine.name },
  });
  const identityMismatch =
    machineStatus?.state === "identity_mismatch" || machine.state === "identity_mismatch";
  const assertIdentity = () => {
    if (!identityMismatch) return;
    throw new CoreIdentityChangedError({
      expectedCoreId: machineStatus?.expectedId ?? machine.id,
      ...(machineStatus?.actualId && { actualCoreId: machineStatus.actualId }),
    });
  };
  const exec: CoreMachineTarget["exec"] = async (request, signal) => {
    assertIdentity();
    return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
      execSessionProgram(session, { ...request, on: machine.name }, signal),
    );
  };
  return {
    coreId: machine.id,
    name: machine.name,
    ...(status && { status }),
    machine: {
      ...machine,
      ...(identityMismatch && { state: "identity_mismatch" }),
      sourceCoreId: localCoreId,
      ...(machineStatus && { targetStatus: machineStatus }),
      exec,
      async readFile(request, signal) {
        assertIdentity();
        return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
          readSessionFile(session, { ...request, on: machine.name }, signal),
        );
      },
    },
    directory: { terminals },
    async readDirectory(signal, options) {
      assertIdentity();
      const fresh = await readFreshDirectory(path, localCoreId, rpcSession, signal, options);
      if (
        !fresh.machines?.some(
          ({ name, id, state }) =>
            name === machine.name && id === machine.id && state === "connected",
        )
      )
        throw new CoreProtocolError("Machine directory is unavailable.");
      return fresh.terminals
        .filter(({ address }) => address.startsWith(prefix))
        .map((terminal) => {
          terminal.address = terminal.address.slice(prefix.length);
          return terminal;
        });
    },
    exec,
    documents: (signal: AbortSignal) => ({
      async read(name: string) {
        assertIdentity();
        const reply = await withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
          callSessionDocument(session, "doc.get", { name, on: machine.name }, signal),
        );
        if (reply.kind !== "result") throw new CoreProtocolError("Invalid document read reply.");
        return reply.value;
      },
      async write(name: string, version: number, value: object) {
        assertIdentity();
        return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
          callSessionDocument(
            session,
            "doc.set",
            { name, version, value, on: machine.name },
            signal,
          ),
        );
      },
    }),
    observe: (
      terminal: string,
      signal: AbortSignal,
      onRoute?: (route: CoreObservationRoute) => void,
      options?: CoreObserveOptions,
    ) => {
      assertIdentity();
      return observeWithStreamPool(
        path,
        localCoreId,
        address(terminal),
        signal,
        acquireStreamSession,
        {
          ...(rpcSession && { session: rpcSession }),
          ...attachOptions(options, onRoute, machineRoute(terminal)),
        },
      );
    },
    async terminal(terminal: string, signal: AbortSignal) {
      assertIdentity();
      return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
        readSessionTerminal(session, address(terminal), signal),
      );
    },
    async run(request: CoreRunRequest, signal: AbortSignal) {
      assertIdentity();
      const opened = await withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
        runSessionTerminal(session, { ...request, on: machine.name }, signal),
      );
      if (!opened.startsWith(prefix))
        throw new CoreProtocolError("Machine terminal address is unexpected.");
      return opened.slice(prefix.length);
    },
    async kill(terminal: string, signal: AbortSignal) {
      assertIdentity();
      return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
        killSessionTerminal(session, address(terminal), signal),
      );
    },
    async label(terminal: string, labels: Readonly<Record<string, string>>, signal: AbortSignal) {
      assertIdentity();
      return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
        labelSessionTerminal(session, address(terminal), labels, signal),
      );
    },
    async screen(terminal: string, signal: AbortSignal, lines?: number) {
      assertIdentity();
      return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
        readSessionScreen(session, address(terminal), signal, lines),
      );
    },
    openActive: (terminal, grid, signal, onRoute, options) => {
      assertIdentity();
      return openActiveWithStreamPool(
        path,
        localCoreId,
        address(terminal),
        grid,
        signal,
        acquireStreamSession,
        attachOptions(options, onRoute, machineRoute(terminal)),
      );
    },
    async input(terminal, input, signal) {
      assertIdentity();
      return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
        sendSessionInput(session, address(terminal), input, signal),
      );
    },
  };
}
