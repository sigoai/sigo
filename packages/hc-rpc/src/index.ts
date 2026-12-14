import { randomBytes } from "node:crypto";
import { createConnection, type Socket } from "node:net";

import {
  CoreIdentityChangedError,
  CoreProtocolError,
  CoreRpcError,
  CoreSessionError,
} from "./errors.ts";
import {
  CoreReader,
  encodeFrame,
  encodeJsonRpcRequest,
  FRAME_KIND,
  parseHandshakeResult,
  parseSizeControlFlag,
  readReply,
} from "./framing.ts";
import { readSessionTerminal } from "./methods.ts";
import { CoreRpcSession } from "./session.ts";

export {
  CoreIdentityChangedError,
  CoreInputUnavailable,
  CoreProtocolError,
  CoreRpcError,
  CoreSessionError,
  isCoreFailure,
  isCoreFramedModeUnsupported,
  isCoreRpcTimeout,
  isWriteOutcomeUnknown,
  type CoreSessionErrorCode,
  type CoreSessionErrorOptions,
  type CoreSessionErrorStage,
} from "./errors.ts";
export {
  CoreReader,
  encodeFrame,
  encodeJsonRpcRequest,
  FRAME_KIND,
  HEADER_BYTES,
  MAX_MESSAGE_BYTES,
  parseHandshakeResult,
  parseJsonRpcMessage,
  readReply,
  type CoreFrame,
  type CoreHandshakeIdentity,
  type FrameKind,
  type JsonRpcIncoming,
} from "./framing.ts";
export {
  computeReconnectDelay,
  DEFAULT_RECONNECT_BASE_DELAY_MS,
  DEFAULT_RECONNECT_JITTER_RATIO,
  DEFAULT_RECONNECT_MAX_DELAY_MS,
  type ReconnectBackoffOptions,
} from "./backoff.ts";
export {
  CoreRpcSession,
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_HANDSHAKE_TIMEOUT_MS,
  DEFAULT_IDLE_HEARTBEAT_MS,
  DEFAULT_MAX_BUFFERED_EVENTS,
  DEFAULT_MAX_IN_FLIGHT,
  DEFAULT_PROBE_TIMEOUT_MS,
  DEFAULT_RPC_TIMEOUT_MS,
  probeCoreAlive,
  type CoreEventNotification,
  type CoreEventSubscribeOptions,
  type CoreEventSubscription,
  type CoreHeartbeatEvent,
  type CoreHeartbeatTrigger,
  type CoreRpcCallOptions,
  type CoreRpcSessionOptions,
  type CoreSessionCloseListener,
  type CoreSessionCreditEvent,
  type CoreSessionCreditListener,
  type CoreSessionHeartbeatListener,
  type CoreSessionNotification,
  type CoreSessionNotificationListener,
  type CoreTerminalAttachOptions,
  type CoreTerminalChannel,
  type CoreTerminalChannelFrame,
} from "./session.ts";
export {
  callSessionDocument,
  EXEC_TIMEOUT_MS,
  execSessionProgram,
  FILE_READ_TIMEOUT_MS,
  INPUT_TIMEOUT_MS,
  interruptSession,
  killSessionTerminal,
  labelSessionTerminal,
  readSessionDirectory,
  readSessionFile,
  readSessionMachines,
  readSessionScreen,
  readSessionTerminal,
  runSessionTerminal,
  sendSessionInput,
  type CoreDocumentReply,
  type CoreFileReadRequest,
  type CoreFileReadResult,
  type CoreInterruptOutcome,
  type CoreMachineExecRequest,
  type CoreMachineExecResult,
  type CoreRunRequest,
} from "./methods.ts";

const RPC_TIMEOUT_MS = 3000;
const { DATA, CREDIT, CLOSE, RESIZE, SIZE_CONTROL, FACTS, AUTOMATIC_INPUT } = FRAME_KIND;

async function helloFramed(
  socket: Socket,
  reader: CoreReader,
): Promise<ReturnType<typeof parseHandshakeResult>> {
  socket.write(encodeJsonRpcRequest(1, "hello", { generation: 1, framed: true }) + "\n");
  const identity = parseHandshakeResult(readReply(await reader.line(), 1));
  if (!identity.framed) throw new CoreProtocolError("Unsupported core handshake.");
  return identity;
}

interface LandedTerminalFile {
  path: string;
  foreground: string | undefined;
}

function terminalForeground(foreground: unknown): string | undefined {
  if (
    typeof foreground === "object" &&
    foreground &&
    "name" in foreground &&
    typeof foreground.name === "string"
  )
    return foreground.name;
}

export interface CoreFileTransfer {
  chunk(offset: number, data: Buffer): Promise<void>;
  finish(): Promise<LandedTerminalFile>;
  close(): void;
}

/** Chunked upload over a dedicated connection. Tells core to discard any incomplete transfer before closing. */
export async function openCoreFileTransfer(
  path: string,
  coreId: string,
  address: string,
  name: string,
  bytes: number,
  expected: { pid: number; createdMs: number },
  signal: AbortSignal,
): Promise<CoreFileTransfer> {
  signal.throwIfAborted();
  const socket = createConnection({ path });
  const reader = new CoreReader(socket);
  const transfer = randomBytes(16).toString("hex");
  let id = 1;
  let begun = false;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    if (begun && !socket.destroyed) {
      socket.end(
        encodeFrame(
          0,
          DATA,
          Buffer.from(encodeJsonRpcRequest(++id, "terminal.put_abort", { transfer })),
        ),
      );
    } else socket.destroy();
  }
  signal.addEventListener("abort", close, { once: true });
  socket.setTimeout(RPC_TIMEOUT_MS, () => socket.destroy());
  async function call(method: string, params: object) {
    signal.throwIfAborted();
    if (closed) throw new CoreProtocolError("Core file transfer is closed.");
    const requestId = ++id;
    socket.write(
      encodeFrame(0, DATA, Buffer.from(encodeJsonRpcRequest(requestId, method, params))),
    );
    const reply = await reader.frame();
    if (reply?.channel !== 0 || reply.kind !== DATA)
      throw new CoreProtocolError("Missing core file reply.");
    signal.throwIfAborted();
    return readReply(reply.data, requestId);
  }
  async function instance() {
    const value = await call("terminal.get", { terminal: address });
    if (
      !value ||
      typeof value !== "object" ||
      !("state" in value) ||
      value.state !== "live" ||
      !("created_ms" in value) ||
      value.created_ms !== expected.createdMs ||
      !("pid" in value) ||
      value.pid !== expected.pid
    )
      throw new CoreProtocolError("Terminal is unavailable for file transfer.");
    return terminalForeground("foreground" in value ? value.foreground : undefined);
  }
  try {
    if ((await helloFramed(socket, reader)).id !== coreId) throw new CoreIdentityChangedError();
    await instance();
    begun = true;
    const reply = await call("terminal.put_begin", { terminal: address, name, bytes, transfer });
    if (
      !reply ||
      typeof reply !== "object" ||
      !("transfer" in reply) ||
      reply.transfer !== transfer
    )
      throw new CoreProtocolError("Invalid core file begin reply.");
    socket.setTimeout(0);
    return {
      async chunk(offset: number, data: Buffer) {
        socket.setTimeout(RPC_TIMEOUT_MS);
        const reply = await call("terminal.put_chunk", {
          transfer,
          offset,
          data: data.toString("base64"),
        });
        if (
          !reply ||
          typeof reply !== "object" ||
          !("bytes" in reply) ||
          reply.bytes !== offset + data.byteLength
        )
          throw new CoreProtocolError("Invalid core file chunk reply.");
        socket.setTimeout(0);
      },
      async finish() {
        socket.setTimeout(RPC_TIMEOUT_MS);
        await instance();
        const reply = await call("terminal.put_finish", { transfer });
        begun = false;
        if (
          !reply ||
          typeof reply !== "object" ||
          !("bytes" in reply) ||
          reply.bytes !== bytes ||
          !("path" in reply) ||
          typeof reply.path !== "string"
        )
          throw new CoreProtocolError("Invalid core file finish reply.");
        return { path: reply.path, foreground: await instance() };
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

/** Host core's terminal.put forwards chunks over the configured machine connection so the target core saves the file. */
export async function putMachineTerminalFile(
  socketPath: string,
  route: {
    hostCoreId: string;
    coreId: string;
    machineName: string;
    address: string;
    pid: number;
    createdMs: number;
  },
  name: string,
  bytes: Buffer,
  signal: AbortSignal,
): Promise<LandedTerminalFile | undefined> {
  signal.throwIfAborted();
  const socket = createConnection({ path: socketPath, signal });
  const reader = new CoreReader(socket);
  const terminal = `${route.coreId}/${route.address}`;
  const address = `${route.machineName}/${route.address}`;
  async function call(id: number, method: string, params: object) {
    signal.throwIfAborted();
    socket.write(encodeFrame(0, DATA, Buffer.from(encodeJsonRpcRequest(id, method, params))));
    const reply = await reader.frame();
    if (reply?.channel !== 0 || reply.kind !== DATA)
      throw new CoreProtocolError("Missing core file reply.");
    signal.throwIfAborted();
    return readReply(reply.data, id);
  }
  async function matchingInstance(id: number) {
    const value = await call(id, "terminal.get", { terminal }).catch((error: unknown) => {
      if (
        error instanceof CoreRpcError &&
        typeof error.kind === "string" &&
        ["not_found", "finished", "unavailable", "machine_unknown"].includes(error.kind)
      )
        return;
      throw error;
    });
    if (
      typeof value === "object" &&
      value !== null &&
      "address" in value &&
      value.address === address &&
      "state" in value &&
      value.state === "live" &&
      "created_ms" in value &&
      value.created_ms === route.createdMs &&
      "pid" in value &&
      value.pid === route.pid
    )
      return {
        foreground: terminalForeground("foreground" in value ? value.foreground : undefined),
      };
  }
  try {
    socket.setTimeout(RPC_TIMEOUT_MS, () => socket.destroy());
    if ((await helloFramed(socket, reader)).id !== route.hostCoreId || !(await matchingInstance(2)))
      return;
    socket.setTimeout(0);
    const reply = await call(3, "terminal.put", { terminal, name, data: bytes.toString("base64") });
    if (
      typeof reply !== "object" ||
      reply === null ||
      !("bytes" in reply) ||
      reply.bytes !== bytes.length ||
      !("path" in reply) ||
      typeof reply.path !== "string"
    )
      throw new CoreProtocolError("Invalid core file reply.");
    socket.setTimeout(RPC_TIMEOUT_MS);
    const instance = await matchingInstance(4);
    if (instance) return { path: reply.path, ...instance };
  } finally {
    socket.destroy();
  }
}

export type CoreObserveEvent =
  | { kind: "resize"; cols: number; rows: number }
  | { kind: "data"; data: Uint8Array };

/** PTY dimensions: columns and rows. */
export type Grid = { cols: number; rows: number };
/**
 * Commands on an active (takeover) stream. `automatic` is a terminal's answer to a program query (SIGO-353): sent as AUTOMATIC_INPUT when
 * the attach reported `automatic_input`, otherwise as DATA. `facts` reports the viewer's cell size in device pixels (FACTS frame).
 */
export type ViewerCommand =
  | { kind: "data"; data: Uint8Array; onWritten?: (epochMs: number) => void }
  | { kind: "automatic"; data: Uint8Array }
  | ({ kind: "resize" } & Grid)
  | { kind: "facts"; cell: CellPixels };
export type SendViewerCommand = (command: ViewerCommand) => boolean;

export interface CoreAttachedInstance {
  pid: number;
  createdMs: number;
}

export interface ObserveCoreOptions {
  /** Preferred first grid, applied only if a size-control core accepts the passive attach. */
  initialGrid?: Grid;
  /** Optional shared control session to the local core to reuse, avoiding extra connections when polling remote/legacy core sizes. */
  session?: CoreRpcSession;
  /** Optional persistent framed stream session to multiplex this `terminal.attach` channel onto. */
  streamSession?: CoreRpcSession;
  onInstance?: (instance: CoreAttachedInstance) => void;
  /** Number of main-screen history lines core should replay before the first screen draw on attach (SIGO-287, for local VT). */
  history?: number;
}

export function observeCore(
  path: string,
  coreId: string,
  address: string,
  signal: AbortSignal,
  options?: ObserveCoreOptions,
): AsyncGenerator<CoreObserveEvent> {
  const streamSession =
    options?.streamSession && options.streamSession.framed && options.streamSession.state === "open"
      ? options.streamSession
      : undefined;
  return streamViewer({
    path,
    coreId,
    address,
    signal,
    ...(streamSession && { streamSession }),
    ...(options?.session && { sharedSession: options.session }),
    ...(options?.onInstance && { onInstance: options.onInstance }),
    ...(options?.history !== undefined && { history: options.history }),
    ...(options?.initialGrid && { initialGrid: options.initialGrid }),
  });
}

/** Viewer cell size in device pixels: `[width, height]` (core `Display.cell`). */
export type CellPixels = readonly [number, number];

export interface OpenActiveCoreOptions {
  /** Optional persistent framed stream session to multiplex this active/presize `terminal.attach` channel onto. */
  streamSession?: CoreRpcSession;
  onInstance?: (instance: CoreAttachedInstance) => void;
  /** Main-screen history lines core replays before the first paint (core honors `history` on active attaches too). */
  history?: number;
}

/** An active (takeover/presize) `terminal.attach` channel: commands go up through `send`, screen output comes back on `events`. */
export interface ActiveCoreStream {
  send: SendViewerCommand;
  /**
   * Screen output of this channel (ADR-0049 decision 8: the single channel per terminal, fanned out by the caller).
   * Active channels never carry RESIZE notifications; the caller owns the grid it sends. Ends when the channel closes.
   * Callers must keep consuming it: CREDIT is returned only as frames are pulled.
   */
  events: AsyncGenerator<CoreObserveEvent>;
}

export async function openActiveCore(
  path: string,
  coreId: string,
  address: string,
  grid: Grid,
  signal: AbortSignal,
  options?: OpenActiveCoreOptions,
): Promise<ActiveCoreStream> {
  let send: SendViewerCommand | undefined;
  const streamSession =
    options?.streamSession && options.streamSession.framed && options.streamSession.state === "open"
      ? options.streamSession
      : undefined;
  const viewer = streamViewer({
    path,
    coreId,
    address,
    signal,
    ...(streamSession && { streamSession }),
    ...(options?.onInstance && { onInstance: options.onInstance }),
    ...(options?.history !== undefined && { history: options.history }),
    active: {
      grid,
      onReady: (write) => {
        send = write;
      },
    },
  });
  const first = await viewer.next();
  if (first.done || !send) throw new CoreProtocolError("Active viewer closed before attach.");
  const firstEvent = first.value;
  const events = (async function* () {
    try {
      yield firstEvent;
      yield* viewer;
    } catch (error) {
      // Releasing the channel by aborting ends the stream; only failures before that are reported.
      if (!signal.aborted) throw error;
    } finally {
      await viewer.return(undefined);
    }
  })();
  return { send, events };
}

/**
 * Observing streams for remote / legacy cores track dimensions by polling terminal facts, backing off to every 3s when unchanged.
 * Reuses a separate framed RPC session to read terminal size (avoiding mixing RPC replies onto the attach screen frame channel) and aborts immediately when the screen stream ends.
 */
const GRID_POLL_MS = 1000;
const GRID_POLL_MAX_MS = 3000;

function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Shared dimension-polling generator for remote/legacy cores that do not push RESIZE frames (`resize_notifications: false`). */
async function* pollTerminalGrids(
  path: string,
  coreId: string,
  address: string,
  pollSignal: AbortSignal,
  sharedSession: CoreRpcSession | undefined,
  getLastGrid: () => Grid | undefined,
  onGrid: (grid: Grid) => void,
  onStop: () => void,
): AsyncGenerator<CoreObserveEvent> {
  let delay = GRID_POLL_MS;
  let ownedPollSession: CoreRpcSession | undefined;
  try {
    while (!pollSignal.aborted) {
      await waitFor(delay, pollSignal);
      if (pollSignal.aborted) return;
      let facts: unknown;
      const useShared =
        sharedSession !== undefined &&
        sharedSession.state === "open" &&
        sharedSession.coreId === coreId;
      try {
        let activeSession: CoreRpcSession;
        if (useShared) {
          activeSession = sharedSession;
        } else {
          if (!ownedPollSession || ownedPollSession.state !== "open") {
            ownedPollSession?.close();
            ownedPollSession = await CoreRpcSession.connect(path, {
              expectedCoreId: coreId,
              signal: pollSignal,
            });
          }
          activeSession = ownedPollSession;
        }
        facts = await readSessionTerminal(activeSession, address, pollSignal);
      } catch {
        if (pollSignal.aborted) return;
        if (!useShared) {
          ownedPollSession?.close();
          ownedPollSession = undefined;
        }
        delay = Math.min(delay * 2, GRID_POLL_MAX_MS);
        continue;
      }
      if (typeof facts !== "object" || facts === null || !("cols" in facts) || !("rows" in facts)) {
        delay = Math.min(delay * 2, GRID_POLL_MAX_MS);
        continue;
      }
      const cols = facts.cols;
      const rows = facts.rows;
      if (typeof cols !== "number" || typeof rows !== "number" || cols < 1 || rows < 1) {
        delay = Math.min(delay * 2, GRID_POLL_MAX_MS);
        continue;
      }
      const lastGrid = getLastGrid();
      if (lastGrid?.cols === cols && lastGrid.rows === rows) {
        // Back off to every 3s when unchanged to avoid unnecessary SSH round-trips to machine targets.
        delay = Math.min(delay * 2, GRID_POLL_MAX_MS);
        continue;
      }
      delay = GRID_POLL_MS;
      onGrid({ cols, rows });
      yield { kind: "resize", cols, rows };
    }
  } finally {
    ownedPollSession?.close();
    onStop();
  }
}
/** Merge two observation event streams: yield whichever arrives first, and close the other on completion. */
async function* mergeObserve(
  frames: AsyncGenerator<CoreObserveEvent>,
  grids: AsyncGenerator<CoreObserveEvent>,
): AsyncGenerator<CoreObserveEvent> {
  let nextFrame = frames.next();
  let nextGrid = grids.next();
  const tagged = <Side extends "frames" | "grids">(
    side: Side,
    value: Promise<IteratorResult<CoreObserveEvent>>,
  ) => value.then((result) => ({ side, result }));
  try {
    while (true) {
      const ready = await Promise.race([tagged("frames", nextFrame), tagged("grids", nextGrid)]);
      if (ready.result.done) return;
      yield ready.result.value;
      if (ready.side === "frames") nextFrame = frames.next();
      else nextGrid = grids.next();
    }
  } finally {
    await frames.return?.(undefined).catch(() => undefined);
    await grids.return?.(undefined).catch(() => undefined);
  }
}

interface ActiveViewerSpec {
  readonly grid: Grid;
  readonly onReady: (send: SendViewerCommand) => void;
}

interface ViewerBackend {
  readonly terminal: Record<string, unknown>;
  readonly resizeNotifications: boolean;
  readonly sizeControl: boolean;
  readonly automaticInput: boolean;
  isOpen(): boolean;
  nextFrame(): Promise<{ readonly kind: number; readonly data: Buffer } | undefined>;
  writeFrame(kind: number, payload: Buffer, checkBackpressure?: boolean): boolean;
  onInitialTimeout(): void;
  didInitialTimeout(): boolean;
  close(): void;
}

function isUnavailableAttachError(error: unknown): boolean {
  return (
    error instanceof CoreRpcError &&
    (error.kind === "not_found" || error.kind === "finished" || error.kind === "unavailable")
  );
}

function viewerAttachGrid(
  address: string,
  supportsSizeControl: boolean,
  active: ActiveViewerSpec | undefined,
  initialGrid: Grid | undefined,
) {
  // A Machine target can negotiate different features from the local core that forwards its stream.
  const preferred = supportsSizeControl && !address.includes("/") ? initialGrid : undefined;
  return {
    grid: active?.grid ?? preferred ?? { cols: 80, rows: 24 },
    observe: !active && !preferred,
    sizeControl: preferred !== undefined,
  };
}

async function openMultiplexedViewerBackend(options: {
  readonly coreId: string;
  readonly address: string;
  readonly signal: AbortSignal;
  readonly streamSession: CoreRpcSession;
  readonly active?: ActiveViewerSpec;
  readonly initialGrid?: Grid;
  readonly history?: number;
}): Promise<ViewerBackend | undefined> {
  const { coreId, address, signal, streamSession, active, initialGrid, history } = options;
  const { grid, observe, sizeControl } = viewerAttachGrid(
    address,
    streamSession.sizeControl,
    active,
    initialGrid,
  );
  if (streamSession.coreId !== coreId) return undefined;
  let attached: Awaited<ReturnType<CoreRpcSession["attachTerminal"]>>;
  try {
    attached = await streamSession.attachTerminal({
      address,
      ...grid,
      observe,
      resizeNotifications: observe,
      sizeControl,
      ...(history !== undefined && history > 0 && { history }),
      timeoutMs: RPC_TIMEOUT_MS,
      signal,
    });
  } catch (error) {
    if (isUnavailableAttachError(error)) return undefined;
    throw error;
  }

  let initialTimedOut = false;
  return {
    terminal: attached.terminal,
    resizeNotifications: attached.resizeNotifications,
    sizeControl: attached.sizeControl,
    automaticInput: attached.automaticInput,
    isOpen: () => attached.state === "open",
    nextFrame: () => attached.nextFrame(),
    writeFrame: (kind, payload, checkBackpressure) =>
      attached.writeFrame(
        kind,
        payload,
        checkBackpressure ? { checkBackpressure: true } : undefined,
      ),
    onInitialTimeout: () => {
      initialTimedOut = true;
      attached.close();
    },
    didInitialTimeout: () => initialTimedOut,
    close: () => attached.close(),
  };
}

async function openDedicatedViewerBackend(options: {
  readonly path: string;
  readonly coreId: string;
  readonly address: string;
  readonly signal: AbortSignal;
  readonly active?: ActiveViewerSpec;
  readonly initialGrid?: Grid;
  readonly history?: number;
}): Promise<ViewerBackend | undefined> {
  const { path, coreId, address, signal, active, initialGrid, history } = options;
  const socket = createConnection({ path, signal });
  const reader = new CoreReader(socket);
  const attachTimeout = setTimeout(
    () => socket.destroy(new CoreProtocolError("Core attach timed out.")),
    RPC_TIMEOUT_MS,
  );
  try {
    // Verify identity on the same connection used for attach so a swapped socket after directory lookup is rejected.
    const identity = await helloFramed(socket, reader);
    if (identity.id !== coreId) {
      socket.destroy();
      return undefined;
    }
    const { grid, observe, sizeControl } = viewerAttachGrid(
      address,
      identity.sizeControl,
      active,
      initialGrid,
    );
    socket.write(
      encodeFrame(
        0,
        DATA,
        Buffer.from(
          encodeJsonRpcRequest(2, "terminal.attach", {
            terminal: address,
            ...grid,
            observe,
            resize_notifications: observe,
            ...(sizeControl && { size_control: true, resumed: true }),
            ...(history !== undefined && history > 0 && { history }),
          }),
        ),
      ),
    );
    const reply = await reader.frame();
    if (!reply || reply.channel !== 0 || reply.kind !== DATA) {
      throw new CoreProtocolError("Missing core attach reply.");
    }
    let result: unknown;
    try {
      result = readReply(reply.data, 2);
    } catch (error) {
      if (isUnavailableAttachError(error)) {
        socket.destroy();
        return undefined;
      }
      throw error;
    }
    if (
      typeof result !== "object" ||
      result === null ||
      !("channel" in result) ||
      typeof result.channel !== "number" ||
      !Number.isInteger(result.channel) ||
      result.channel < 1 ||
      result.channel > 0xffffffff ||
      !("terminal" in result) ||
      typeof result.terminal !== "object" ||
      result.terminal === null ||
      !("address" in result.terminal)
    ) {
      throw new CoreProtocolError("Unsupported core attach response.");
    }
    const channel = result.channel;
    return {
      terminal: { ...result.terminal },
      resizeNotifications: "resize_notifications" in result && result.resize_notifications === true,
      sizeControl: parseSizeControlFlag("size_control" in result ? result.size_control : undefined),
      automaticInput: "automatic_input" in result && result.automatic_input === true,
      isOpen: () => !socket.destroyed && socket.writable,
      async nextFrame() {
        const message = await reader.frame();
        if (!message) return undefined;
        if (message.channel !== channel) throw new CoreProtocolError("Unexpected core channel.");
        if (message.kind === CLOSE) return undefined;
        return { kind: message.kind, data: message.data };
      },
      writeFrame(kind, payload, checkBackpressure) {
        if (socket.destroyed || !socket.writable) return false;
        if (checkBackpressure && socket.writableLength > 65536) return false;
        socket.write(encodeFrame(channel, kind, payload));
        return true;
      },
      onInitialTimeout: () => {
        socket.destroy(new CoreProtocolError("Core attach timed out."));
      },
      didInitialTimeout: () => false,
      close: () => socket.destroy(),
    };
  } catch (error) {
    socket.destroy();
    throw error;
  } finally {
    clearTimeout(attachTimeout);
  }
}

async function* streamViewer(options: {
  readonly path: string;
  readonly coreId: string;
  readonly address: string;
  readonly signal: AbortSignal;
  readonly streamSession?: CoreRpcSession;
  readonly active?: ActiveViewerSpec;
  readonly initialGrid?: Grid;
  readonly sharedSession?: CoreRpcSession;
  readonly onInstance?: (instance: CoreAttachedInstance) => void;
  readonly history?: number;
}): AsyncGenerator<CoreObserveEvent> {
  const {
    path,
    coreId,
    address,
    signal,
    streamSession,
    active,
    initialGrid,
    sharedSession,
    onInstance,
    history,
  } = options;
  const backend = streamSession
    ? await openMultiplexedViewerBackend({
        coreId,
        address,
        signal,
        streamSession,
        ...(active && { active }),
        ...(initialGrid && { initialGrid }),
        ...(history !== undefined && { history }),
      })
    : await openDedicatedViewerBackend({
        path,
        coreId,
        address,
        signal,
        ...(active && { active }),
        ...(initialGrid && { initialGrid }),
        ...(history !== undefined && { history }),
      });
  if (!backend) return;

  const timeout = setTimeout(() => backend.onInitialTimeout(), RPC_TIMEOUT_MS);
  const onAbort = () => backend.close();
  if (signal.aborted) {
    clearTimeout(timeout);
    backend.close();
    return;
  }
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    const terminal = backend.terminal;
    if (terminal["address"] !== address) return;
    const pid = terminal["pid"];
    const createdMs = terminal["created_ms"];
    if (
      onInstance &&
      typeof pid === "number" &&
      Number.isSafeInteger(pid) &&
      pid > 0 &&
      typeof createdMs === "number" &&
      Number.isSafeInteger(createdMs) &&
      createdMs >= 0
    ) {
      onInstance({ pid, createdMs });
    }

    const reported = (grid: Grid | undefined): grid is Grid =>
      grid !== undefined && grid.cols > 0 && grid.rows > 0;
    const attachedGrid =
      typeof terminal["cols"] === "number" && typeof terminal["rows"] === "number"
        ? { cols: terminal["cols"], rows: terminal["rows"] }
        : undefined;
    // Legacy cores and remote cores forwarded via `hc machine` do not push resize notifications (`resize_notifications: false`);
    // poll terminal facts periodically and emit a resize when dimensions change (SIGO-200).
    const tracksGrid = !active && !backend.resizeNotifications && !backend.sizeControl;
    let hasGrid = false;
    let lastGrid: Grid | undefined;
    if (tracksGrid && reported(attachedGrid)) {
      clearTimeout(timeout);
      hasGrid = true;
      lastGrid = attachedGrid;
      yield { kind: "resize", cols: attachedGrid.cols, rows: attachedGrid.rows };
    }

    const automaticInput = backend.automaticInput;
    active?.onReady((command) => {
      if (signal.aborted || !backend.isOpen()) return false;
      try {
        let written: boolean;
        if (command.kind === "data") {
          written = backend.writeFrame(DATA, Buffer.from(command.data), true);
        } else if (command.kind === "automatic") {
          written = backend.writeFrame(
            automaticInput ? AUTOMATIC_INPUT : DATA,
            Buffer.from(command.data),
            true,
          );
        } else if (command.kind === "facts") {
          written = backend.writeFrame(
            FACTS,
            Buffer.from(JSON.stringify({ cell: command.cell })),
            true,
          );
        } else {
          const size = Buffer.allocUnsafe(4);
          size.writeUInt16LE(command.cols);
          size.writeUInt16LE(command.rows, 2);
          written = backend.writeFrame(RESIZE, size, true);
          if (written) {
            lastGrid = { cols: command.cols, rows: command.rows };
          }
        }
        if (!written) return false;
      } catch (error) {
        const input = command.kind === "data" || command.kind === "automatic";
        throw new CoreSessionError("stream", "closed", {
          method: input
            ? "terminal.input"
            : command.kind === "facts"
              ? "terminal.facts"
              : "terminal.resize",
          outcomeUnknown: input,
          cause: error,
        });
      }
      if (command.kind === "data") command.onWritten?.(performance.timeOrigin + performance.now());
      return true;
    });

    const pollAbort = new AbortController();
    const pollSignal = AbortSignal.any([signal, pollAbort.signal]);
    // Coalesce all frames consumed in the same macrotask turn into one CREDIT frame (SIGO-296).
    let owed = 0;
    let returning: ReturnType<typeof setImmediate> | undefined;
    const returnCredit = () => {
      returning = undefined;
      if (!owed || !backend.isOpen()) return;
      const credit = Buffer.allocUnsafe(4);
      credit.writeUInt32LE(owed);
      owed = 0;
      backend.writeFrame(CREDIT, credit);
    };

    const frames = async function* (): AsyncGenerator<CoreObserveEvent> {
      try {
        for (
          let message = await backend.nextFrame();
          message;
          message = await backend.nextFrame()
        ) {
          if (
            (message.kind === RESIZE && message.data.length === 4) ||
            (backend.sizeControl &&
              message.kind === SIZE_CONTROL &&
              message.data.length === 5 &&
              (message.data[4] === 0 || message.data[4] === 1))
          ) {
            const cols = message.data.readUInt16LE(0);
            const rows = message.data.readUInt16LE(2);
            if (!cols || !rows) throw new CoreProtocolError("Invalid core grid.");
            clearTimeout(timeout);
            hasGrid = true;
            lastGrid = { cols, rows };
            yield { kind: "resize", cols, rows };
          } else if (message.kind === DATA && (active || hasGrid)) {
            clearTimeout(timeout);
            yield { kind: "data", data: message.data };
            owed += message.data.length;
            returning ??= setImmediate(returnCredit);
          } else {
            throw new CoreProtocolError("Unsupported core viewer frame.");
          }
        }
        if (backend.didInitialTimeout()) {
          throw new CoreProtocolError("Core attach timed out.");
        }
      } finally {
        if (returning) clearImmediate(returning);
        pollAbort.abort();
      }
    };

    if (!tracksGrid) {
      yield* frames();
      return;
    }
    yield* mergeObserve(
      frames(),
      pollTerminalGrids(
        path,
        coreId,
        address,
        pollSignal,
        sharedSession,
        () => lastGrid,
        (grid) => {
          lastGrid = grid;
          hasGrid = true;
        },
        () => pollAbort.abort(),
      ),
    );
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", onAbort);
    backend.close();
  }
}
