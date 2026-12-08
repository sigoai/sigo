/** Connected core identity does not match expected: caller should end the current subscription and restart once the directory provides a new core (SIGO-195 review C5). */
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

/** Input calls fail with this when the terminal does not exist, has finished, or temporarily cannot accept input (Kept terminal awaiting a replacement shell). */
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

/** Stage where the session error occurred: distinguishes connect, handshake, single RPC, heartbeat probe, stream close, and identity change. */
export type CoreSessionErrorStage =
  | "connect"
  | "handshake"
  | "rpc"
  | "heartbeat"
  | "stream"
  | "identity";

/** Stable session error code. */
export type CoreSessionErrorCode =
  | "connect_failed"
  | "handshake_failed"
  | "framed_unsupported"
  | "timeout"
  | "aborted"
  | "closed"
  | "protocol_error"
  | "identity_changed"
  | "backpressure";

export interface CoreSessionErrorOptions {
  method?: string;
  outcomeUnknown?: boolean;
  durationMs?: number;
  message?: string;
  cause?: unknown;
}

/**
 * Typed error for long-lived framed RPC sessions.
 * Callers can inspect `stage` and `code` to tell a single RPC timeout (session still alive) from a closed or failed connection (needs reconnect).
 */
export class CoreSessionError extends Error {
  override name: string = "CoreSessionError";
  readonly stage: CoreSessionErrorStage;
  readonly code: CoreSessionErrorCode;
  readonly method: string | undefined;
  /** True when a write was sent and its acknowledgement was lost due to connection close etc.; callers must not auto-replay. */
  readonly outcomeUnknown: boolean;
  readonly durationMs: number | undefined;

  constructor(
    stage: CoreSessionErrorStage,
    code: CoreSessionErrorCode,
    options?: CoreSessionErrorOptions,
  ) {
    const fallback = options?.method
      ? `Core ${stage} failed (${code}) during ${options.method}.`
      : `Core ${stage} failed (${code}).`;
    super(
      options?.message || fallback,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.stage = stage;
    this.code = code;
    this.method = options?.method;
    this.outcomeUnknown = options?.outcomeUnknown ?? false;
    this.durationMs = options?.durationMs;
  }
}

/** Whether this is a single RPC timeout (not equivalent to losing the entire core session). */
export function isCoreRpcTimeout(error: unknown): error is CoreSessionError {
  return error instanceof CoreSessionError && error.stage === "rpc" && error.code === "timeout";
}

/** Whether a `requireFramed: true` handshake was rejected solely because the peer replied without `framed: true`. */
export function isCoreFramedModeUnsupported(error: unknown): error is CoreSessionError {
  return (
    error instanceof CoreSessionError &&
    error.stage === "handshake" &&
    error.code === "framed_unsupported"
  );
}

/** A write was sent but its acknowledgement was lost (timeout, connection close, or abort after send): callers must never auto-replay. */
export function isWriteOutcomeUnknown(error: unknown): error is CoreSessionError {
  return error instanceof CoreSessionError && error.outcomeUnknown;
}

/** Core response violated the protocol (incomplete frame, missing reply fields, unrecognized handshake): this core is unusable for the caller right now. */
export class CoreProtocolError extends Error {
  override name = "CoreProtocolError";
}

/**
 * Whether this exception indicates "core is currently unavailable": protocol error, core rejection, session error (connect, handshake, timeout, closed),
 * identity changed, terminal input unavailable, connection-layer system error (ECONNREFUSED, ENOENT, EPIPE...), abort, or timeout.
 * Everything else (TypeError, etc.) is a caller bug and should be rethrown.
 */
export function isCoreFailure(error: unknown): boolean {
  if (
    error instanceof CoreProtocolError ||
    error instanceof CoreRpcError ||
    error instanceof CoreSessionError ||
    error instanceof CoreIdentityChangedError ||
    error instanceof CoreInputUnavailable
  )
    return true;
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError" || error.name === "TimeoutError") return true;
  return "code" in error && typeof error.code === "string" && error.code.startsWith("E");
}
