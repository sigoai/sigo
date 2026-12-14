import { observeCore, openActiveCore } from "@sigo/hc-rpc";
import type {
  CoreAttachedInstance,
  CoreDocumentReply,
  CoreFileReadRequest,
  CoreFileReadResult,
  CoreInterruptOutcome,
  CoreMachineExecRequest,
  CoreMachineExecResult,
  CoreRunRequest,
  Grid,
} from "@sigo/hc-rpc";
import type { z } from "zod";

import type { coreMachineSchema, LocalCoreStatus, MachineTargetStatus } from "../contract.ts";
import type { EnvironmentProjectionOptions } from "./environment-projection.ts";
import type { LocalCoreManagerOptions } from "./local-core-manager.ts";
import type { MachineTargetProjectionOptions } from "./machine-target-projection.ts";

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
