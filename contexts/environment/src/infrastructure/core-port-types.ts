import type { z } from "zod";

import type {
  CoreMachine,
  coreMachineSchema,
  coreSessionStageSchema,
  EnvironmentDirectory,
  EnvironmentStreamEvent,
  LocalCoreStatus,
  MachineTargetStatus,
} from "../contract.ts";

/** Connected core identity does not match expected. */
export class CoreIdentityChangedError extends Error {
  override name: string = "CoreIdentityChangedError";
  readonly stage: CoreSessionErrorStage = "identity";
  readonly code: CoreSessionErrorCode = "identity_changed";
  readonly expectedCoreId: string | undefined;
  readonly actualCoreId: string | undefined;

  constructor(options?: { expectedCoreId?: string; actualCoreId?: string }) {
    super("Core identity changed.");
    this.expectedCoreId = options?.expectedCoreId;
    this.actualCoreId = options?.actualCoreId;
  }
}

/** Input calls fail with this when the terminal does not exist, has finished, or cannot accept input. */
export class CoreInputUnavailable extends Error {
  override name: string = "CoreInputUnavailable";
}

/** JSON-RPC business error explicitly returned by core (e.g. `not_found`, `conflict`, `unavailable`). */
export class CoreRpcError extends Error {
  override name: string = "CoreRpcError";
  readonly kind: unknown;
  readonly rpcCode: number | undefined;
  readonly method: string | undefined;

  constructor(
    kind: unknown,
    options?: {
      rpcCode?: number;
      method?: string;
      message?: string;
    },
  ) {
    super(options?.message || "Core rejected an RPC request.");
    this.kind = kind;
    this.rpcCode = options?.rpcCode;
    this.method = options?.method;
  }
}

export type CoreSessionErrorStage = z.infer<typeof coreSessionStageSchema>;

export type CoreSessionErrorCode =
  | "connect_failed"
  | "handshake_failed"
  | "framed_unsupported"
  | "timeout"
  | "aborted"
  | "closed"
  | "protocol_error"
  | "identity_changed"
  | "backpressure_exceeded"
  | "write_outcome_unknown"
  | "rpc_error";

export interface CoreSessionErrorOptions {
  readonly stage?: CoreSessionErrorStage;
  readonly code?: CoreSessionErrorCode;
  readonly cause?: unknown;
  readonly writeOutcomeUnknown?: boolean;
  readonly method?: string;
}

/** Transport or session-level core error. */
export class CoreSessionError extends Error {
  override name: string = "CoreSessionError";
  readonly stage: CoreSessionErrorStage;
  readonly code: CoreSessionErrorCode;
  readonly writeOutcomeUnknown: boolean;
  readonly method: string | undefined;

  constructor(message: string, options: CoreSessionErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.stage = options.stage ?? "rpc";
    this.code = options.code ?? "closed";
    this.writeOutcomeUnknown = options.writeOutcomeUnknown ?? false;
    this.method = options.method;
  }
}

/** Wire framing or protocol violation from core. */
export class CoreProtocolError extends CoreSessionError {
  override name: string = "CoreProtocolError";

  constructor(message: string, options: CoreSessionErrorOptions = {}) {
    super(message, { ...options, code: "protocol_error" });
  }
}

export function isWriteOutcomeUnknown(error: unknown): boolean {
  return (
    error instanceof CoreSessionError &&
    (error.writeOutcomeUnknown || error.code === "write_outcome_unknown")
  );
}

export function isCoreFailure(error: unknown): boolean {
  if (
    error instanceof CoreProtocolError ||
    error instanceof CoreRpcError ||
    error instanceof CoreSessionError ||
    error instanceof CoreIdentityChangedError ||
    error instanceof CoreInputUnavailable
  ) {
    return true;
  }
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError" || error.name === "TimeoutError") return true;
  return "code" in error && typeof error.code === "string" && error.code.startsWith("E");
}

export type CoreGrid = { cols: number; rows: number };

export type CoreDocumentReply =
  | { readonly kind: "result"; readonly value: unknown }
  | { readonly kind: "conflict"; readonly value?: never };

export interface CoreFileReadRequest {
  readonly path: string;
  readonly cwd?: string | null;
  readonly offset?: number;
  readonly limit?: number;
  readonly on?: string;
}

export interface CoreFileReadResult {
  readonly text: string;
  readonly first: number;
  readonly last: number;
  readonly lines: number;
}

export interface CoreInterruptOutcome {
  readonly key: string;
  readonly outcome: string;
}

export interface CoreMachineExecRequest {
  readonly argv: readonly string[];
  readonly cwd?: string | null;
  readonly env?: Readonly<Record<string, string>>;
  readonly input?: Buffer | Uint8Array | string;
  readonly on?: string;
  readonly timeoutSeconds?: number;
}

export interface CoreMachineExecResult {
  readonly code: number | null;
  readonly timedOut: boolean;
  readonly truncated: boolean;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
}

export interface CoreRunRequest {
  readonly argv: readonly string[];
  readonly cwd: string | null;
  readonly fallbackCwd?: string | null;
  readonly name: string | null;
  readonly labels: Readonly<Record<string, string>>;
  readonly keep: boolean;
  readonly on?: string;
}

export interface CoreDocuments {
  read(name: string): Promise<unknown>;
  write(name: string, version: number, value: object): Promise<CoreDocumentReply>;
}

export type CoreMachineTarget = z.infer<typeof coreMachineSchema> & {
  sourceCoreId: string;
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

export interface CoreAttachedInstance {
  pid: number;
  createdMs: number;
}

export interface CoreObservationRoute extends CoreAttachedInstance {
  socket: string;
  coreId: string;
  address: string;
  machine?: { hostCoreId: string; name: string };
}

export interface CoreObserveOptions {
  readonly history?: number;
  readonly initialGrid?: CoreGrid;
}

export type CellPixels = readonly [number, number];

export interface ViewerDisplay {
  cell?: CellPixels;
  fg?: string;
  bg?: string;
  cursor?: string;
}

export type ViewerCommand =
  | { kind: "data"; data: Uint8Array; onWritten?: (epochMs: number) => void }
  | { kind: "automatic"; data: Uint8Array }
  | ({ kind: "resize" } & CoreGrid)
  | { kind: "facts"; display: ViewerDisplay };

export type SendViewerCommand = (command: ViewerCommand) => boolean;

export type CoreObserveEvent =
  | { kind: "resize"; cols: number; rows: number }
  | { kind: "data"; data: Uint8Array };

export interface ActiveCoreStream {
  send: SendViewerCommand;
  events: AsyncGenerator<CoreObserveEvent>;
}

export interface CoreRawTerminal {
  readonly [key: string]: unknown;
  readonly address: string;
  readonly name?: string | null | undefined;
  readonly title?: string | undefined;
  readonly state: "live" | "finished";
  readonly pid?: number | null | undefined;
  readonly cwd?: string | undefined;
  readonly argv?: readonly string[] | undefined;
  readonly foreground?:
    | {
        readonly [key: string]: unknown;
        readonly pid?: number | null | undefined;
        readonly cwd?: string | undefined;
        readonly argv?: readonly string[] | undefined;
      }
    | null
    | undefined;
  readonly status?:
    | { readonly [key: string]: unknown; readonly app?: string | undefined }
    | null
    | undefined;
  readonly labels?: Readonly<Record<string, string>> | undefined;
  readonly exit_code?: number | null | undefined;
  readonly finished_ms?: number | null | undefined;
}

export interface TerminalSizeChange {
  coreId: string;
  address: string;
  cols: number;
  rows: number;
}

export type EnvironmentDeltaOrigin = "snapshot" | "event" | "missed";

export interface EnvironmentTerminalDelta {
  readonly coreId: string;
  readonly coreName: string | null;
  readonly origin: EnvironmentDeltaOrigin;
  readonly generation: number;
  readonly seq: number;
  readonly terminals: ReadonlyMap<string, CoreRawTerminal>;
  readonly machines?: readonly CoreMachine[];
  readonly changedAddress?: string;
  readonly eventType?: string;
  readonly removed?: boolean;
}

export interface DocInvalidatedEvent {
  readonly coreId: string;
  readonly docName: string;
  readonly version?: number;
  readonly reason: "snapshot" | "event" | "missed" | "resync";
}

export interface EnvironmentProjectionSnapshot {
  readonly revision: number;
  readonly generation: number;
  readonly directory: EnvironmentDirectory;
  readonly localCore: LocalCoreStatus;
  readonly machines: readonly MachineTargetStatus[];
}

export interface ProjectedTerminalCandidate {
  readonly localCorePath: string;
  readonly localCoreId: string;
  readonly coreId: string;
  readonly address: string;
  readonly state: "live" | "finished";
  readonly machineName?: string;
}

export interface EnvironmentProjection {
  subscribeStream(listener: (event: EnvironmentStreamEvent) => void): () => void;
  subscribeDeltas(listener: (delta: EnvironmentTerminalDelta) => void): () => void;
  onDocInvalidated(listener: (event: DocInvalidatedEvent) => void): () => void;
  onTerminalSize(listener: (event: TerminalSizeChange) => void): () => void;
  currentDeltas(): EnvironmentTerminalDelta[];
  readTerminal(coreId: string, address: string, signal?: AbortSignal): Promise<unknown>;
  findCandidate(coreId: string, address: string): ProjectedTerminalCandidate | undefined;
  ensureReady(signal?: AbortSignal): Promise<EnvironmentProjectionSnapshot>;
  close(): void;
}

export interface CoreSession {
  readonly coreId: string;
  readonly socketPath?: string;
  readonly coreName?: string | undefined;
  readonly name: string;
  readonly machine?: CoreMachineTarget;
  readonly status?: LocalCoreStatus;
  readonly directory: unknown;
  readDirectory(signal: AbortSignal, options?: { finished?: boolean }): Promise<unknown>;
  documents(signal: AbortSignal): CoreDocuments;
  observe(
    address: string,
    signal: AbortSignal,
    onRoute?: (route: CoreObservationRoute) => void,
    options?: CoreObserveOptions,
  ): AsyncGenerator<CoreObserveEvent>;
  terminal(address: string, signal: AbortSignal): Promise<unknown>;
  exec: CoreMachineTarget["exec"];
  run(request: CoreRunRequest, signal: AbortSignal): Promise<string>;
  kill(address: string, signal: AbortSignal): Promise<void>;
  label(
    address: string,
    labels: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<void>;
  screen(address: string, signal: AbortSignal, lines?: number): Promise<string | undefined>;
  openActive(
    address: string,
    grid: CoreGrid,
    signal: AbortSignal,
    onRoute?: (route: CoreObservationRoute) => void,
    options?: CoreObserveOptions,
  ): Promise<ActiveCoreStream>;
  input(
    address: string,
    input: { keys: readonly string[] } | { text: string; unlessBlocked?: boolean },
    signal: AbortSignal,
  ): Promise<void>;
  interrupt?(address: string, signal: AbortSignal): Promise<CoreInterruptOutcome>;
  putFile?(
    address: string,
    name: string,
    bytes: Buffer,
    signal: AbortSignal,
  ): Promise<{ path: string; foreground?: string | undefined } | undefined>;
}

export interface CoreSessions {
  readonly projection: EnvironmentProjection | undefined;
  list(
    signal?: AbortSignal,
    options?: { finished?: boolean; refresh?: boolean },
  ): Promise<CoreSession[]>;
  find(coreId: string, signal: AbortSignal): Promise<CoreSession | undefined>;
  open?(coreId: string, signal: AbortSignal): Promise<CoreSession | undefined>;
  openAll?(signal: AbortSignal): Promise<readonly CoreSession[]>;
  invalidate?(coreId: string): void;
  close?(): void;
}
