import wasmUrl from "@sigo/terminal-vt/ghostty-vt.wasm?url";
// Main-thread side of the local presentation path (ADR-0028, SIGO-285): one data channel worker per page;
// the main thread compiles wasm libghostty-vt once, passes it to the worker's parse engine, and keeps a small
// instance solely for key encoding. The main thread never receives raw terminal bytes: the worker returns only screen SAB, PTY size, and control state.
import { inputEncoders, type KeyEncoder, type MouseEncoder } from "@sigo/terminal-vt/input";
import {
  TERMINAL_RECORDS_PATH,
  type TerminalImageType,
  type TerminalReference,
} from "@sigo/terminals/contract";
import type { TerminalGrid } from "@sigo/terminals/contract";

import { pageOrigin } from "../../account/page-location.ts";
import { readDesktopBridge } from "../../desktop/desktop-workbench.ts";
import { requestDesktopRecordLink } from "../../desktop/terminal-records.ts";
import { localEnvironmentProtocol } from "../../environment/protocol-session.ts";
import {
  fromChannelSchema,
  type FromChannel,
  type RecordLinkOffer,
  type ToChannel,
} from "./channel-protocol.ts";

type Reply = Extract<FromChannel, { t: "history" | "search" | "failed" }>;
export type LocalHistory = Extract<FromChannel, { t: "history" }>;
export type LocalSearch = Extract<FromChannel, { t: "search" }>;

/** Events received by a single mount (already dispatched by mountId). */
export type LocalMountEvent =
  | Exclude<FromChannel, { t: "end" | "link" } | Reply>
  | { t: "end"; reason: string };

/**
 * Where an environment's transport comes from (SIGO-293): unregistered environments use the shell-appropriate local transport;
 * remote environments via Relay register their tunnel offer (invoked once per channel open, since proofs are single-use).
 */
export type RecordLinkSource = () => Promise<RecordLinkOffer>;

/** Local scrollback or search produced no result (mount detached, parse worker rebuilt, or channel closed). */
export class LocalQueryFailed extends Error {
  constructor() {
    super("Failed to read local terminal");
    this.name = "LocalQueryFailed";
  }
}

export interface LocalMount {
  readonly id: number;
  /** Take control + RESIZE (without waiting for ack, ADR-0016 revision); returns takeId. */
  take(cols: number, rows: number): number;
  /**
   * Presize (SIGO-299): background mount takeover where Host daemon updates PTY size with a suspended lease, not counting as gaining attention.
   * Uses the same record as take (mount is invisible at this moment), reconciles ack by takeId, and records telemetry separately.
   */
  presize(cols: number, rows: number): number;
  /** Click fallback (SIGO-299): emits a `redrawn` event once the program finishes redrawing at this size. */
  redraw(cols: number, rows: number): void;
  resize(cols: number, rows: number): void;
  /** End a deferred capture: Presize will not resize this hidden pane, so its current grid is the one to capture (SIGO-524 follow-up M1). */
  capture(): void;
  /** Cell size in device pixels for kitty image geometry in the local VT (SIGO-304). */
  setCellSize(width: number, height: number): void;
  setVisible(visible: boolean): void;
  /** Notify local channel and parse worker when pane gains focus to boost scheduling priority for this mount (SIGO-323). */
  focus(): void;
  /** Pre-encoded input bytes; queued behind the takeover ack in the worker when lacking input ownership. */
  input(data: Uint8Array, trace?: { id: number; local: boolean }): void;
  /** Guarded paste input bytes (SIGO-431): receipted, never retried on stale_epoch/not_held; returns guardedId. */
  guardedInput(data: Uint8Array, heldEpoch?: number): number;
  /** Reply to `retake`: unable to take control right now, drop rejected input (worker responds with `unsent`). */
  dropUnsent(): void;
  /** Hand a whole image to the channel (on the same queue as input); returns pasteId, with result arriving as a `paste` event. */
  pasteImage(type: TerminalImageType, bracketed: boolean, data: Uint8Array<ArrayBuffer>): number;
  uploadFile(name: string, epoch: number, data: Uint8Array<ArrayBuffer>): number;
  /** Cancel an unsubmitted transfer. */
  cancelPaste(pasteId: number): void;
  /** Up to `count` lines of local scrollback starting at `start` (0 = oldest), tagged with the SAB generation at read time (SIGO-287). */
  history(start: number, count: number): Promise<LocalHistory>;
  /** Search across local screen and scrollback, returning matches newest-to-oldest (SIGO-287). */
  search(needle: string, options: { caseSensitive: boolean; limit: number }): Promise<LocalSearch>;
  dispose(): void;
}

export interface LocalChannel {
  readonly keys: KeyEncoder;
  readonly mouse: MouseEncoder;
  mount(
    reference: TerminalReference,
    visible: boolean,
    onEvent: (event: LocalMountEvent) => void,
    options?: {
      retainScreen?: boolean;
      retainFinalScreen?: boolean;
      trackOutputCwd?: boolean;
      sizeHint?: TerminalGrid;
      initialGrid?: TerminalGrid;
      deferCapture?: boolean;
    },
  ): LocalMount;
  /** Register transport source for a remote environment (SIGO-293); returns an unregister callback. */
  route(environmentId: string, source: RecordLinkSource): () => void;
}

/**
 * Whether this page can render terminals: the parse worker and renderer share the screen SAB, which requires cross-origin isolation (ADR-0028).
 * Host daemon loopback pages, Desktop shell, and hosted Web all serve COOP same-origin + COEP require-corp (also holds on Safari).
 */
export function localPresentationAvailable(): boolean {
  return typeof crossOriginIsolated === "boolean" && crossOriginIsolated;
}

/**
 * Data channel transport: Desktop asks the main process (direct MessagePort when hosting Host daemon, otherwise its loopback WebSocket);
 * browser uses same-origin WebSocket (cookies sent automatically).
 */
async function recordLink(): Promise<RecordLinkOffer> {
  const desktop = readDesktopBridge();
  const requested = desktop && requestDesktopRecordLink(desktop);
  if (requested) return requested;
  await localEnvironmentProtocol.ready();
  const url = new URL(TERMINAL_RECORDS_PATH, pageOrigin());
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return { kind: "websocket", url: url.href };
}

let channel: Promise<LocalChannel> | undefined;

/** Page-shared data channel (created on first use). */
export function localChannel(): Promise<LocalChannel> {
  channel ??= createLocalChannel();
  return channel;
}

async function createLocalChannel(): Promise<LocalChannel> {
  const module = await WebAssembly.compileStreaming(fetch(wasmUrl));
  // Key/mouse encoding is pure TypeScript (ADR-0049): the main thread compiles the module only to hand it to the channel worker.
  const { keys, mouse } = inputEncoders;
  const worker = new Worker(new URL("./channel-worker.ts", import.meta.url), {
    type: "module",
    name: "sigo-terminal-channel",
  });
  const post = (message: ToChannel, transfer: Transferable[] = []) =>
    worker.postMessage(message, transfer);
  post({ t: "init", module });
  const listeners = new Map<number, (event: LocalMountEvent) => void>();
  /** Which environment transport each mount rides on (notify only mounts on that transport when the whole transport ends). */
  const mountRoutes = new Map<number, string>();
  const sources = new Map<string, RecordLinkSource>();
  // Acceptance telemetry (dev server and test builds only): takeovers sent over the data channel from this page, in send order (address and grid).
  // Takeover records travel inside the worker's WebSocket and are invisible to page probes.
  const takes: { address: string; cols: number; rows: number }[] = [];
  /** Presizes (SIGO-299) tracked separately so takeover counts are unaffected. */
  const presizes: { address: string; cols: number; rows: number }[] = [];
  /** Mounts (SIGO-339): remounting a pane mounts the same terminal again; E2E checks this to ensure layout edits do not remount untouched panes. */
  const mounts: { address: string; mountId: number }[] = [];
  const lifecycle: { kind: "mount" | "unmount"; mountId: number }[] | undefined =
    import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1" ? [] : undefined;
  if (lifecycle) {
    Reflect.set(globalThis, "sigoLocalTakes", takes);
    Reflect.set(globalThis, "sigoLocalPresizes", presizes);
    Reflect.set(globalThis, "sigoLocalMounts", mounts);
    Reflect.set(globalThis, "sigoLocalMountLifecycle", lifecycle);
  }
  let nextPaste = 1;
  let nextGuarded = 1;
  const pending = new Map<
    number,
    { readonly resolve: (reply: Reply) => void; readonly reject: (error: Error) => void }
  >();
  let nextMount = 1;
  let nextTake = 1;
  let nextRequest = 1;
  function request(message: Extract<ToChannel, { t: "history" | "search" }>): Promise<Reply> {
    return new Promise<Reply>((resolve, reject) => {
      pending.set(message.req, { resolve, reject });
      post(message);
    });
  }
  worker.addEventListener("message", (event: MessageEvent<unknown>) => {
    const parsed = fromChannelSchema.safeParse(event.data);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.t === "history" || message.t === "search" || message.t === "failed") {
      const waiting = pending.get(message.req);
      pending.delete(message.req);
      waiting?.resolve(message);
      return;
    }
    if (message.t === "link") {
      const route = message.route;
      const source = sources.get(route) ?? recordLink;
      void source()
        .catch((): RecordLinkOffer => ({ kind: "unavailable" }))
        .then((link) => post({ t: "link", route, link }, link.kind === "port" ? [link.port] : []));
      return;
    }
    if (message.t === "end") {
      for (const waiting of pending.values()) waiting.reject(new LocalQueryFailed());
      pending.clear();
      // Entire channel for this environment ended: treat all mounts on it as disconnected (new mounts will reopen the channel).
      for (const [id, route] of mountRoutes) {
        if (route !== message.route) continue;
        listeners.get(id)?.(message);
        listeners.delete(id);
        mountRoutes.delete(id);
      }
      return;
    }
    const listener = listeners.get(message.mountId);
    listener?.(message);
    if (message.t === "unmounted") {
      if (listeners.delete(message.mountId))
        lifecycle?.push({ kind: "unmount", mountId: message.mountId });
      mountRoutes.delete(message.mountId);
    }
  });
  return {
    keys,
    mouse,
    route(environmentId, source) {
      sources.set(environmentId, source);
      return () => {
        if (sources.get(environmentId) === source) sources.delete(environmentId);
      };
    },
    mount(reference, visible, onEvent, options) {
      const id = nextMount++;
      mounts.push({ address: reference.address, mountId: id });
      lifecycle?.push({ kind: "mount", mountId: id });
      listeners.set(id, onEvent);
      mountRoutes.set(id, reference.environmentId);
      post({
        t: "mount",
        mountId: id,
        visible,
        ...options,
        environmentId: reference.environmentId,
        coreId: reference.coreId,
        address: reference.address,
      });
      return {
        id,
        take(cols, rows) {
          const takeId = nextTake++;
          takes.push({ address: reference.address, cols, rows });
          post({ t: "take", mountId: id, takeId, cols, rows });
          return takeId;
        },
        presize(cols, rows) {
          const takeId = nextTake++;
          presizes.push({ address: reference.address, cols, rows });
          post({ t: "take", mountId: id, takeId, cols, rows });
          return takeId;
        },
        resize: (cols, rows) => post({ t: "resize", mountId: id, cols, rows }),
        capture: () => post({ t: "capture", mountId: id }),
        setCellSize: (width, height) => post({ t: "cell", mountId: id, width, height }),
        redraw: (cols, rows) => post({ t: "redraw", mountId: id, cols, rows }),
        setVisible: (next) => post({ t: "visibility", mountId: id, visible: next }),
        focus: () => post({ t: "focus", mountId: id }),
        input(data, trace) {
          const copy = data.slice();
          post(
            {
              t: "input",
              mountId: id,
              data: copy,
              ...(trace && { trace: trace.id, ...(trace.local && { local: true }) }),
            },
            [copy.buffer],
          );
        },
        guardedInput(data, heldEpoch) {
          const guardedId = nextGuarded++;
          const copy = data.slice();
          post(
            {
              t: "input",
              mountId: id,
              data: copy,
              guardedId,
              ...(heldEpoch !== undefined && { heldEpoch }),
            },
            [copy.buffer],
          );
          return guardedId;
        },
        dropUnsent: () => post({ t: "dropUnsent", mountId: id }),
        pasteImage(type, bracketed, data) {
          const pasteId = nextPaste++;
          post({ t: "image", mountId: id, pasteId, type, bracketed, data }, [data.buffer]);
          return pasteId;
        },
        uploadFile(name, epoch, data) {
          const pasteId = nextPaste++;
          post({ t: "fileUpload", mountId: id, pasteId, epoch, name, data }, [data.buffer]);
          return pasteId;
        },
        cancelPaste: (pasteId) => post({ t: "pasteCancel", mountId: id, pasteId }),
        async history(start, count) {
          const reply = await request({
            t: "history",
            mountId: id,
            req: nextRequest++,
            start,
            count,
          });
          if (reply.t !== "history") throw new LocalQueryFailed();
          return reply;
        },
        async search(needle, { caseSensitive, limit }) {
          const reply = await request({
            t: "search",
            mountId: id,
            req: nextRequest++,
            needle,
            caseSensitive,
            limit,
          });
          if (reply.t !== "search") throw new LocalQueryFailed();
          return reply;
        },
        dispose() {
          mountRoutes.delete(id);
          if (!listeners.delete(id)) return;
          lifecycle?.push({ kind: "unmount", mountId: id });
          post({ t: "unmount", mountId: id });
        },
      };
    },
  };
}
