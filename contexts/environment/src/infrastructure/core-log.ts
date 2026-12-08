import { CoreIdentityChangedError, CoreRpcError, CoreSessionError } from "@sigo/hc-rpc";

import type {
  CoreLogEntry,
  CoreLogKind,
  CoreLogOutcome,
  CoreLogScope,
  CoreLogStage,
} from "../contract.ts";

// Structured connection diagnostic log (SIGO-257; "View connection log" on the DeskStateCoreLost board):
// kept in memory up to MAX_ENTRIES; enforces strict field allowlisting and redaction, never logging credentials, tokens, terminal output, or user input bytes.

const MAX_ENTRIES = 200;
const MAX_SOCKET_LENGTH = 256;
const SAFE_CODE_PATTERN = /^[a-z0-9_.-]{1,64}$/i;
const SENSITIVE_PATTERN = /(bearer|token|secret|password|cookie|authorization|private[_-]?key)/i;

export interface CoreLogRecordInput {
  readonly kind: CoreLogKind;
  readonly scope: CoreLogScope;
  readonly stage: CoreLogStage;
  readonly code: string;
  readonly outcome: CoreLogOutcome;
  readonly sockets?: readonly string[];
  readonly durationMs?: number;
  readonly attempt?: number;
  readonly generation?: number;
  readonly terminals?: number;
}

function sanitizeCode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_CODE_PATTERN.test(trimmed) || SENSITIVE_PATTERN.test(trimmed)) {
    return "unknown_error";
  }
  return trimmed.slice(0, 64);
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function sanitizeSocket(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // Strip query strings, fragments, and trailing whitespace content to prevent accidentally leaking tokens or arguments.
  const cleaned = trimmed.split(/[?#\s]/, 1)[0] ?? "";
  if (!cleaned || SENSITIVE_PATTERN.test(cleaned) || hasControlChar(cleaned)) {
    return "<redacted>";
  }
  return cleaned.length > MAX_SOCKET_LENGTH ? cleaned.slice(0, MAX_SOCKET_LENGTH) : cleaned;
}

function sanitizeSockets(sockets: readonly string[] | undefined): string[] {
  if (!sockets?.length) return [];
  const result: string[] = [];
  for (const item of sockets) {
    const safe = sanitizeSocket(item);
    if (safe) result.push(safe);
  }
  return result;
}

function sanitizeInt(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.round(value));
}

function extractSafeError(error: unknown): {
  stage: CoreLogStage;
  code: string;
  durationMs?: number;
} {
  if (error instanceof CoreIdentityChangedError) {
    return { stage: "identity", code: "identity_changed" };
  }
  if (error instanceof CoreSessionError) {
    const stage: CoreLogStage = error.stage === "stream" ? "close" : error.stage;
    const durationMs = sanitizeInt(error.durationMs);
    return {
      stage,
      code: sanitizeCode(error.code),
      ...(durationMs !== undefined && { durationMs }),
    };
  }
  if (error instanceof CoreRpcError) {
    const code = typeof error.kind === "string" ? sanitizeCode(error.kind) : "rpc_error";
    return { stage: "rpc", code };
  }
  if (typeof error === "object" && error !== null && "code" in error) {
    const rawCode = error.code;
    if (typeof rawCode === "string" && SAFE_CODE_PATTERN.test(rawCode)) {
      return { stage: "connect", code: sanitizeCode(rawCode) };
    }
  }
  // Never read unknown error messages so underlying errors cannot leak credentials, terminal output, or user input.
  return { stage: "connect", code: "unknown_error" };
}

/** Keep only redacted structured target identifiers (socket paths); client shells format stage, error code, retry count, and duration from structured fields. */
function formatSafeTargetDetail(sockets: readonly string[]): string {
  if (!sockets.length) return "";
  const joined = sockets.join(", ");
  return joined.length > 512 ? joined.slice(0, 512) : joined;
}

export class CoreLog {
  readonly #entries: CoreLogEntry[] = [];
  readonly #now: () => number;
  #hadFailure = false;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Record a structured connection diagnostic event (strictly allowlisted fields; never writes arbitrary text or sensitive data). */
  record(input: CoreLogRecordInput): void {
    const sockets = sanitizeSockets(input.sockets);
    const code = sanitizeCode(input.code);
    const durationMs = sanitizeInt(input.durationMs);
    const attempt = sanitizeInt(input.attempt);
    const generation = sanitizeInt(input.generation);

    if (input.kind === "unreachable" || input.kind === "reconnecting") {
      this.#hadFailure = true;
    } else if (input.kind === "connected") {
      this.#hadFailure = false;
    }

    const detail = formatSafeTargetDetail(sockets);

    const last = this.#entries.at(-1);
    if (
      last &&
      last.kind === input.kind &&
      last.scope === input.scope &&
      last.stage === input.stage &&
      last.code === code &&
      last.outcome === input.outcome &&
      last.attempt === attempt &&
      last.detail === detail
    ) {
      return;
    }

    const entry: CoreLogEntry = {
      at: this.#now(),
      kind: input.kind,
      detail,
      scope: input.scope,
      stage: input.stage,
      code,
      outcome: input.outcome,
      ...(durationMs !== undefined && { durationMs }),
      ...(attempt !== undefined && { attempt }),
      ...(generation !== undefined && { generation }),
    };

    this.#entries.push(entry);
    if (this.#entries.length > MAX_ENTRIES) {
      this.#entries.splice(0, this.#entries.length - MAX_ENTRIES);
    }
  }

  /** Directory read succeeded: record one entry only when transitioning from disconnected (or initial startup) to connected, listing the connected sockets. */
  connected(sockets: readonly string[], terminals: number): void {
    if (this.#entries.at(-1)?.kind === "connected") return;
    this.record({
      kind: "connected",
      scope: "local_core",
      stage: "rpc",
      code: "ok",
      outcome: this.#hadFailure ? "recovered" : "ok",
      sockets,
      terminals,
    });
  }

  /** Directory read failed: extract only typed stage and stable error code; never write unknown error messages to the log. */
  unreachable(sockets: readonly string[], error: unknown): void {
    const safe = sockets.length
      ? extractSafeError(error)
      : { stage: "connect" as const, code: "no_socket" };
    this.record({
      kind: "unreachable",
      scope: "local_core",
      stage: safe.stage,
      code: safe.code,
      outcome: safe.stage === "identity" ? "identity_changed" : "failed",
      sockets,
      ...(safe.durationMs !== undefined && { durationMs: safe.durationMs }),
    });
  }

  selected(socket: string): void {
    this.record({
      kind: "selected",
      scope: "local_core",
      stage: "select",
      code: "selected",
      outcome: "selected",
      sockets: [socket],
    });
  }

  entries(): CoreLogEntry[] {
    return [...this.#entries];
  }
}
