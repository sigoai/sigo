// Observing and active terminal streams from a local or multiplexed core connection.
import { CoreProtocolError, CoreSessionError } from "./errors.ts";
import { FRAME_KIND } from "./framing.ts";
import { RPC_TIMEOUT_MS } from "./handshake.ts";
import { CoreRpcSession } from "./session.ts";
import {
  openDedicatedViewerBackend,
  openMultiplexedViewerBackend,
  type ActiveViewerSpec,
} from "./viewer-backend.ts";
import { mergeObserve, pollTerminalGrids } from "./viewer-poll.ts";

const { DATA, CREDIT, RESIZE, SIZE_CONTROL, FACTS, AUTOMATIC_INPUT } = FRAME_KIND;

export type CoreObserveEvent =
  | { kind: "resize"; cols: number; rows: number }
  | { kind: "data"; data: Uint8Array };

/** PTY dimensions: columns and rows. */
export type Grid = { cols: number; rows: number };
/**
 * Commands on an active (takeover) stream. `automatic` is a terminal's answer to a program query (SIGO-353): sent as AUTOMATIC_INPUT when
 * the attach reported `automatic_input`, otherwise as DATA. `facts` reports the viewer's display (FACTS frame): core merges it field by field.
 */
export type ViewerCommand =
  | { kind: "data"; data: Uint8Array; onWritten?: (epochMs: number) => void }
  | { kind: "automatic"; data: Uint8Array }
  | ({ kind: "resize" } & Grid)
  | { kind: "facts"; display: ViewerDisplay };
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

/**
 * Viewer display facts (core `Display`): cell pixels and default colors as `#rrggbb` (core ignores `#rgb` and names). Core answers pixel-size
 * and color queries (CSI 14/16 t, OSC 10/11/12, CSI ? 996 n) from the lease holder's facts and keeps fields a report omits.
 */
export interface ViewerDisplay {
  cell?: CellPixels;
  fg?: string;
  bg?: string;
  cursor?: string;
}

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
          written = backend.writeFrame(FACTS, Buffer.from(JSON.stringify(command.display)), true);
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
