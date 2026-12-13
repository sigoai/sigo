import { CoreInputUnavailable, CoreProtocolError, CoreRpcError } from "./errors.ts";
import type { CoreRpcCallOptions, CoreRpcSession } from "./session.ts";

/** Result of one `machine.exec` run: exit code and raw stdout/stderr bytes (base64 on the wire). */
export interface CoreMachineExecResult {
  code: number | null;
  timedOut: boolean;
  truncated: boolean;
  stdout: Buffer;
  stderr: Buffer;
}

export interface CoreMachineExecRequest {
  argv: readonly string[];
  cwd?: string | null;
  env?: Readonly<Record<string, string>>;
  /** Optional raw stdin bytes (base64 on the wire, max 8 MiB); omit to close stdin immediately. */
  input?: Buffer | Uint8Array | string;
  /** Run on another connected machine (`machine.name`); omit to run on this core. */
  on?: string;
  /** Seconds; core default is 60, max 600. */
  timeoutSeconds?: number;
}

/** Parameters for core `file.read`: reads lines of a UTF-8 text file here or on a machine target (`on`). */
export interface CoreFileReadRequest {
  /** Absolute path, or relative to `cwd` (or target machine's home when `on` is set). */
  path: string;
  cwd?: string | null;
  /** 1-based first line to return. */
  offset?: number;
  /** Maximum number of lines to return (core caps at 8 MiB). */
  limit?: number;
  /** Read on another connected machine (`machine.name`); omit to read on this core. */
  on?: string;
}

/** Result of one core `file.read` call: UTF-8 lines with original line endings preserved. */
export interface CoreFileReadResult {
  text: string;
  first: number;
  last: number;
  lines: number;
}

/** Launch parameters preserved for rerun, taken from `terminal.get` of a finished terminal. */
export interface CoreRunRequest {
  argv: readonly string[];
  cwd: string | null;
  /** Retry directory if core explicitly refuses to start. null lets the target core choose its home directory. */
  fallbackCwd?: string | null;
  name: string | null;
  labels: Readonly<Record<string, string>>;
  keep: boolean;
  /**
   * Launch the terminal on another connected machine (SIGO-200): specify `machine.name`, and core returns
   * an address like `machine/t7`. Omit to start on this core.
   */
  on?: string;
}

export type CoreDocumentReply =
  | { readonly kind: "result"; readonly value: unknown }
  | { readonly kind: "conflict"; readonly value?: never };

export const EXEC_TIMEOUT_MS = 70_000;
export const FILE_READ_TIMEOUT_MS = 30_000;
export const INPUT_TIMEOUT_MS = 10_000;
/** How long core watches a stopped program before it answers `still_working` (its default is 10). */
const INTERRUPT_WATCH_SECONDS = 5;
const MAX_EXEC_STDOUT_BYTES = 8 * 1024 * 1024;
const MAX_EXEC_STDIN_BYTES = 8 * 1024 * 1024;

function encodeBase64Input(value: Buffer | Uint8Array | string): string {
  const buffer =
    typeof value === "string"
      ? Buffer.from(value, "utf8")
      : Buffer.isBuffer(value)
        ? value
        : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (buffer.byteLength > MAX_EXEC_STDIN_BYTES) {
    throw new CoreProtocolError("machine.exec input exceeds limit.");
  }
  return buffer.toString("base64");
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function decodeBase64(value: unknown): Buffer {
  if (typeof value !== "string") throw new CoreProtocolError("Invalid machine.exec reply.");
  const buffer = Buffer.from(value, "base64");
  if (buffer.length > MAX_EXEC_STDOUT_BYTES)
    throw new CoreProtocolError("machine.exec output exceeds limit.");
  return buffer;
}

/** Read the terminal directory on a long-lived session (`terminal.list`). */
export function readSessionDirectory(
  session: CoreRpcSession,
  options: CoreRpcCallOptions & { finished?: boolean } = {},
): Promise<unknown> {
  const { finished = false, ...callOptions } = options;
  return session.call("terminal.list", finished ? { all: true } : {}, callOptions);
}

/** Read machine targets added to the host core on a long-lived session (`machine.list`). */
export function readSessionMachines(
  session: CoreRpcSession,
  options: CoreRpcCallOptions = {},
): Promise<unknown> {
  return session.call("machine.list", {}, options);
}

/** Execute `machine.exec` on a long-lived session. */
export async function execSessionProgram(
  session: CoreRpcSession,
  exec: CoreMachineExecRequest,
  signal?: AbortSignal,
): Promise<CoreMachineExecResult> {
  const result = await session.call(
    "machine.exec",
    {
      argv: [...exec.argv],
      ...(exec.cwd !== undefined && { cwd: exec.cwd }),
      ...(exec.env && { env: exec.env }),
      ...(exec.input !== undefined && { input: encodeBase64Input(exec.input) }),
      ...(exec.on && { on: exec.on }),
      ...(exec.timeoutSeconds !== undefined && { timeout: exec.timeoutSeconds }),
    },
    { timeoutMs: EXEC_TIMEOUT_MS, write: true, ...(signal && { signal }) },
  );
  if (typeof result !== "object" || result === null || !("code" in result)) {
    throw new CoreProtocolError("Invalid machine.exec reply.");
  }
  const code = result.code;
  const stdout = "stdout" in result ? result.stdout : undefined;
  const stderr = "stderr" in result ? result.stderr : undefined;
  const timedOut = "timed_out" in result ? result.timed_out : undefined;
  const truncated = "truncated" in result ? result.truncated : undefined;
  if (code !== null && typeof code !== "number")
    throw new CoreProtocolError("Invalid machine.exec reply.");
  return {
    code: code ?? null,
    timedOut: timedOut === true,
    truncated: truncated === true,
    stdout: decodeBase64(stdout ?? ""),
    stderr: decodeBase64(stderr ?? ""),
  };
}

/** Read a UTF-8 text file via core `file.read` (locally or on a connected machine target via `on`). */
export async function readSessionFile(
  session: CoreRpcSession,
  read: CoreFileReadRequest,
  signal?: AbortSignal,
): Promise<CoreFileReadResult> {
  const result = await session.call(
    "file.read",
    {
      path: read.path,
      ...(read.cwd !== undefined && { cwd: read.cwd }),
      ...(read.offset !== undefined && { offset: read.offset }),
      ...(read.limit !== undefined && { limit: read.limit }),
      ...(read.on && { on: read.on }),
    },
    { timeoutMs: FILE_READ_TIMEOUT_MS, ...(signal && { signal }) },
  );
  if (typeof result !== "object" || result === null) {
    throw new CoreProtocolError("Invalid file.read reply.");
  }
  const text = "text" in result ? result.text : undefined;
  const first = "first" in result ? result.first : undefined;
  const last = "last" in result ? result.last : undefined;
  const lines = "lines" in result ? result.lines : undefined;
  if (
    typeof text !== "string" ||
    !isNonNegativeSafeInteger(first) ||
    !isNonNegativeSafeInteger(last) ||
    !isNonNegativeSafeInteger(lines)
  ) {
    throw new CoreProtocolError("Invalid file.read reply.");
  }
  return { text, first, last, lines };
}

/** Read facts for a single terminal on a long-lived session (`terminal.get`); returns undefined if not found. */
export async function readSessionTerminal(
  session: CoreRpcSession,
  address: string,
  signal?: AbortSignal,
): Promise<unknown> {
  try {
    return await session.call("terminal.get", { terminal: address }, { ...(signal && { signal }) });
  } catch (error) {
    if (error instanceof CoreRpcError && error.kind === "not_found") return undefined;
    throw error;
  }
}

/** Launch a new terminal on a long-lived session (`terminal.run`). */
export async function runSessionTerminal(
  session: CoreRpcSession,
  run: CoreRunRequest,
  signal?: AbortSignal,
): Promise<string> {
  const params = {
    argv: run.argv,
    cwd: run.cwd,
    labels: run.labels,
    keep: run.keep,
    no_parent: true,
    no_notify: true,
    ...(run.on && { on: run.on }),
  };
  let result: unknown;
  try {
    result = await session.call(
      "terminal.run",
      { ...params, name: run.name },
      { write: true, ...(signal && { signal }) },
    );
  } catch (error) {
    if (!(error instanceof CoreRpcError)) throw error;
    if (error.kind === "name_taken" && run.name) {
      result = await session.call("terminal.run", params, {
        write: true,
        ...(signal && { signal }),
      });
    } else if (error.kind === "spawn_failed" && run.fallbackCwd !== undefined) {
      result = await session.call(
        "terminal.run",
        { ...params, cwd: run.fallbackCwd, name: run.name },
        { write: true, ...(signal && { signal }) },
      );
    } else {
      throw error;
    }
  }
  if (
    typeof result !== "object" ||
    result === null ||
    !("address" in result) ||
    typeof result.address !== "string" ||
    !result.address
  ) {
    throw new CoreProtocolError("Invalid terminal run reply.");
  }
  return result.address;
}

/** Terminate and remove a terminal on a long-lived session (`terminal.kill` + `terminal.rm`). */
export async function killSessionTerminal(
  session: CoreRpcSession,
  address: string,
  signal?: AbortSignal,
): Promise<void> {
  for (const method of ["terminal.kill", "terminal.rm"] as const) {
    try {
      await session.call(method, { terminal: address }, { write: true, ...(signal && { signal }) });
    } catch (error) {
      if (error instanceof CoreRpcError && error.kind === "not_found") return;
      throw error;
    }
  }
}

/** Set or clear terminal labels on a long-lived session (`terminal.label`). */
export async function labelSessionTerminal(
  session: CoreRpcSession,
  address: string,
  labels: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<void> {
  await session.call(
    "terminal.label",
    { terminal: address, labels },
    { write: true, ...(signal && { signal }) },
  );
}

/**
 * Read terminal screen text on a long-lived session (`terminal.read`); when `lines` > 0, also includes that many lines of scrollback above the screen (main screen).
 */
export async function readSessionScreen(
  session: CoreRpcSession,
  address: string,
  signal?: AbortSignal,
  lines = 0,
): Promise<string | undefined> {
  let result: unknown;
  try {
    result = await session.call(
      "terminal.read",
      { terminal: address, lines },
      { ...(signal && { signal }) },
    );
  } catch (error) {
    if (error instanceof CoreRpcError && error.kind === "not_found") return undefined;
    throw error;
  }
  if (typeof result !== "object" || result === null || !("text" in result)) {
    throw new CoreProtocolError("Invalid terminal read reply.");
  }
  if (typeof result.text !== "string") throw new CoreProtocolError("Invalid terminal read reply.");
  return result.text;
}

/**
 * Send named keys or text on a long-lived session (`terminal.keys` / `terminal.send`). Text is forced through a blocked
 * prompt unless `unlessBlocked`, which lets core refuse it (`kind: "blocked"`) while the agent waits on a request.
 */
export async function sendSessionInput(
  session: CoreRpcSession,
  address: string,
  input: { keys: readonly string[] } | { text: string; unlessBlocked?: boolean },
  signal?: AbortSignal,
): Promise<void> {
  try {
    if ("keys" in input) {
      await session.call(
        "terminal.keys",
        { terminal: address, keys: input.keys },
        { timeoutMs: INPUT_TIMEOUT_MS, write: true, ...(signal && { signal }) },
      );
    } else {
      await session.call(
        "terminal.send",
        { terminal: address, text: input.text, force: !input.unlessBlocked, wait: false },
        { timeoutMs: INPUT_TIMEOUT_MS, write: true, ...(signal && { signal }) },
      );
    }
  } catch (error) {
    if (
      error instanceof CoreRpcError &&
      (error.kind === "not_found" || error.kind === "finished" || error.kind === "unavailable")
    ) {
      throw new CoreInputUnavailable();
    }
    throw error;
  }
}

/** What core did for `terminal.interrupt`: the stop key it pressed and whether the program stopped working. */
export interface CoreInterruptOutcome {
  /** `esc` for a program whose status names an agent core knows, else `ctrl+c`. */
  readonly key: string;
  /** `stopped`, `still_working`, `exited` or `unknown` (core 0.1.23); only `stopped` means the turn ended. */
  readonly outcome: string;
}

/**
 * Press the program's own stop key on a long-lived session (`terminal.interrupt`): core picks the key from the
 * program's status, encodes it as the program negotiated, and watches a few seconds for it to stop working.
 */
export async function interruptSession(
  session: CoreRpcSession,
  address: string,
  signal?: AbortSignal,
): Promise<CoreInterruptOutcome> {
  let result: unknown;
  try {
    result = await session.call(
      "terminal.interrupt",
      { terminal: address, timeout: INTERRUPT_WATCH_SECONDS },
      { timeoutMs: INPUT_TIMEOUT_MS, write: true, ...(signal && { signal }) },
    );
  } catch (error) {
    if (
      error instanceof CoreRpcError &&
      (error.kind === "not_found" || error.kind === "finished" || error.kind === "unavailable")
    ) {
      throw new CoreInputUnavailable();
    }
    throw error;
  }
  if (
    typeof result !== "object" ||
    result === null ||
    !("key" in result) ||
    !("outcome" in result) ||
    typeof result.key !== "string" ||
    typeof result.outcome !== "string"
  ) {
    throw new CoreProtocolError("Invalid terminal interrupt reply.");
  }
  return { key: result.key, outcome: result.outcome };
}

/** Read or write a shared document on a long-lived session (`doc.get` / `doc.set`). */
export async function callSessionDocument(
  session: CoreRpcSession,
  method: "doc.get" | "doc.set",
  params:
    | { name: string; on?: string }
    | { name: string; version: number; value: object; on?: string },
  signal?: AbortSignal,
): Promise<CoreDocumentReply> {
  try {
    const value = await session.call(method, params, {
      write: method === "doc.set",
      ...(signal && { signal }),
    });
    return { kind: "result", value } as const;
  } catch (error) {
    if (method === "doc.set" && error instanceof CoreRpcError && error.kind === "conflict") {
      return { kind: "conflict" } as const;
    }
    throw error;
  }
}
