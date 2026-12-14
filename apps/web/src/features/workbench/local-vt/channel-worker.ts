// Data-channel worker (ADR-0028, SIGO-285): directly owns the data channel to Host daemon -- binary WebSocket in browser
// (`/api/terminal/records`), MessagePort from main process on desktop with managed Host daemon (SIGO-289), or E2E encrypted tunnel
// for remote computers via Relay (SIGO-293, one per computer, mounts routed by environmentId); transport is provided by main thread
// per shell (`link` request), terminal bytes go straight from transport into the local terminal engine (parse worker pool) without passing through main thread.
// Main thread only sends mount, take, resize, and encoded input; receives screen SAB, PTY size, and control state.
//
// Take control, sizing, and input queuing are delegated per mount to ChannelMount (ADR-0016 rev, SIGO-291): take + RESIZE is sent without waiting for receipt,
// local display reflows immediately; subsequent inputs queue until the `taken` receipt (new epoch) arrives, then send in order with the epoch.
import { createTerminalEngine, type TerminalEngine } from "@sigo/terminal-vt/engine";
import {
  decodeDownstreamRecord,
  encodeTerminalRecord,
  TerminalRecordReader,
  TERMINAL_RECORDS_RESUME_VERSION,
  type DownstreamRecord,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import { ChannelMount } from "./channel-mount.ts";
import {
  toChannelSchema,
  type FromChannel,
  type RecordLinkOffer,
  type ToChannel,
} from "./channel-protocol.ts";
import { FirstScreen } from "./first-screen.ts";
import { HistoryTiers } from "./history-tiers.ts";
import {
  openPortLink,
  openRelayLink,
  openSocketLink,
  type RecordLink,
  type RecordLinkEvents,
} from "./record-link.ts";
import { RedrawWait } from "./redraw-wait.ts";
import { REMOTE_BUDGET_BYTES_PER_SECOND } from "./remote-mounts.ts";
import { WinchResponse } from "./winch-response.ts";

interface ChannelScope {
  postMessage(message: FromChannel, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
}

const scope = globalThis as unknown as ChannelScope;
const TRANSFER_OUTPUT = { transfer: true } as const;

/**
 * Transport for one computer (SIGO-293): one for local computer (loopback WebSocket or port), one tunnel per computer via Relay.
 * `link === "requested"` means already requested from main thread and awaiting reply.
 */
interface Route {
  readonly key: string;
  link: RecordLink | "requested" | undefined;
  open: boolean;
  readonly outbox: UpstreamRecord[];
  /** Record-set revision from this channel's `hello` (SIGO-353): records added by later revisions are sent only once it is known. */
  revision: number | undefined;
  retry?: ReturnType<typeof setTimeout>;
  retryMs?: number;
}

let engine: TerminalEngine | undefined;
const routes = new Map<string, Route>();
/** Downstream records arriving before engine is ready, processed in order once ready. */
const early: { route: string; record: DownstreamRecord }[] = [];
const mounts = new Map<number, ChannelMount>();
/** How much history each mount keeps in the engine (recent for visible and recently visited, background for others). */
/** Mounts whose deferred capture was released before their engine mounted (SIGO-524 follow-up M1). */
const captureReleased = new Set<number>();
const tiers = new HistoryTiers();
/** Which transport each mount uses. */
const mountRoutes = new Map<number, string>();
/**
 * First-screen completion check after mount (SIGO-293); checks again when PTY size changes (redraw after takeover).
 */
const firstScreens = new Map<number, FirstScreen>();
/** Replacement mounts already displaying a retained frame, awaiting the new stream's replay. */
const resumeReady = new Set<number>();
const replayPending = new Set<number>();
const finalScreens = new Set<number>();
const ptySizes = new Map<number, { cols: number; rows: number }>();
/** Cell size in device pixels per mount (SIGO-304), applied when the engine mounts the terminal. */
const cells = new Map<number, { width: number; height: number }>();
/** Click fallback: mounts waiting for program to finish redrawing at new size (SIGO-299). */
const redraws = new Map<number, RedrawWait>();
/** Whether each mount's program redraws on SIGWINCH (SIGO-296): click fallback decides whether to wait based on this. */
const winches = new Map<number, WinchResponse>();

function winchOf(mountId: number): WinchResponse {
  let response = winches.get(mountId);
  if (!response) {
    response = new WinchResponse(
      (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
      (redraws) => {
        if (mounts.has(mountId)) post({ t: "winch", mountId, redraws });
      },
    );
    winches.set(mountId, response);
  }
  return response;
}

function forgetWinch(mountId: number) {
  winches.get(mountId)?.dispose();
  winches.delete(mountId);
}

/** Currently focused / most recently interacted mount: synced to parse workers for priority scheduling (SIGO-323). */
let focusedMountId: number | undefined;

function prioritize(mountId: number) {
  focusedMountId = mountId;
  if (mounts.get(mountId)?.engineMounted) engine?.setPriority(String(mountId));
}

function watchRedraw(mountId: number, grid: { cols: number; rows: number }) {
  redraws.get(mountId)?.cancel();
  const wait = new RedrawWait(grid, (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  });
  redraws.set(mountId, wait);
  const pty = ptySizes.get(mountId);
  if (pty) wait.size(pty);
  void wait.done.then(() => {
    if (redraws.get(mountId) !== wait) return;
    redraws.delete(mountId);
    // Report only after redraw bytes are published to SAB so main thread switches on that exact frame.
    void engine?.flush().then(() => {
      if (mounts.has(mountId)) post({ t: "redrawn", mountId });
    });
  });
}
function post(message: FromChannel, transfer: Transferable[] = []) {
  scope.postMessage(message, transfer);
}

function routeOf(key: string): Route {
  let route = routes.get(key);
  if (!route) {
    route = { key, link: undefined, open: false, outbox: [], revision: undefined };
    routes.set(key, route);
  }
  return route;
}

function requestLink(route: Route) {
  if (route.link || route.retry !== undefined) return;
  route.link = "requested";
  post({ t: "link", route: route.key });
}

function transmit(route: Route, record: UpstreamRecord) {
  const link = route.link;
  if (!link || link === "requested") return;
  const prepared =
    record.kind === "mount" ? mounts.get(record.mountId)?.prepareMount(record) : record;
  if (prepared) link.send(encodeTerminalRecord(prepared));
}

function send(key: string, record: UpstreamRecord) {
  const route = routeOf(key);
  if (route.open) transmit(route, record);
  else route.outbox.push(record);
  requestLink(route);
}

/** Main thread returned transport: connect it; treat `unavailable` as closed. */
function connect(key: string, offer: RecordLinkOffer) {
  const route = routes.get(key);
  if (route?.link !== "requested") {
    if (offer.kind === "port") offer.port.close();
    return;
  }
  if (offer.kind === "unavailable") {
    route.link = undefined;
    closed(route);
    return;
  }
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  let current: RecordLink | undefined;
  const events: RecordLinkEvents = {
    open() {
      if (route.link !== current || !current) return;
      // Computer via Relay: declare this channel's output bandwidth cap first, enforced by Host daemon (ADR-0028 "Mount Policy").
      if (offer.kind === "relay")
        current.send(
          encodeTerminalRecord({ kind: "budget", bytesPerSecond: REMOTE_BUDGET_BYTES_PER_SECOND }),
        );
    },
    message(bytes) {
      if (route.link !== current || !current) return;
      let records: DownstreamRecord[];
      try {
        records = reader.push(bytes);
      } catch {
        // Truncated or oversized record: fail the channel without skipping ahead (ADR-0028).
        current.close();
        return;
      }
      for (const record of records) receive(key, record);
    },
    close() {
      if (route.link !== current) return;
      route.link = undefined;
      closed(route);
    },
  };
  current =
    offer.kind === "port"
      ? openPortLink(offer.port, events)
      : offer.kind === "relay"
        ? openRelayLink(offer, events)
        : openSocketLink(offer.url, events);
  route.link = current;
}

function forget(id: number) {
  if (focusedMountId === id) focusedMountId = undefined;
  mounts.get(id)?.end();
  mounts.delete(id);
  mountRoutes.delete(id);
  firstScreens.get(id)?.dispose();
  firstScreens.delete(id);
  replayPending.delete(id);
  resumeReady.delete(id);
  finalScreens.delete(id);
  ptySizes.delete(id);
  cells.delete(id);
  forgetWinch(id);
  captureReleased.delete(id);
  tiers.unmount(id);
  const redraw = redraws.get(id);
  redraws.delete(id);
  redraw?.cancel();
  engine?.unmount(String(id));
}

/**
 * Parse engine rebuilt this terminal after OOM or crash (blank, original size): remount stream on Host daemon to recover from a full screen (review B2).
 * Restart first-screen and redraw checks for the new stream.
 */
function restart(id: number) {
  const mount = mounts.get(id);
  if (!mount) return;
  firstScreens.get(id)?.dispose();
  firstScreens.delete(id);
  const redraw = redraws.get(id);
  redraws.delete(id);
  redraw?.cancel();
  forgetWinch(id);
  mount.restart();
}

/** Keep the local parser and mount while a resumable link recovers. */
function closed(route: Route, reason: Extract<FromChannel, { t: "end" }>["reason"] = "closed") {
  const recoverable = reason === "closed" || reason === "shutdown" || reason === "backlog";
  route.open = false;
  for (let index = early.length - 1; index >= 0; index -= 1)
    if (early[index]?.route === route.key) early.splice(index, 1);
  route.revision = undefined;
  route.outbox.length = 0;
  const retained: ChannelMount[] = [];
  const dropped: number[] = [];
  for (const [id, key] of mountRoutes) {
    if (key !== route.key) continue;
    const mount = mounts.get(id);
    if (recoverable && mount?.disconnect()) retained.push(mount);
    else {
      forget(id);
      dropped.push(id);
    }
  }
  if (!retained.length) {
    delete route.retryMs;
    post({ t: "end", route: route.key, reason });
    return;
  }
  for (const id of dropped) post({ t: "unmounted", mountId: id, reason: "core_unavailable" });
  for (const mount of retained) post({ t: "recovering", mountId: mount.id });
  const wait = route.retryMs ?? 250;
  route.retryMs = Math.min(8000, wait * 2);
  route.retry = setTimeout(() => {
    delete route.retry;
    if (route.outbox.length) requestLink(route);
  }, wait);
  for (const mount of retained) mount.open();
}

function watchFirstScreen(mountId: number) {
  let screen = firstScreens.get(mountId);
  if (!screen) {
    // Size skips pending mounts, so only accepted output can clear a pending replay here.
    replayPending.delete(mountId);
    screen = new FirstScreen({
      schedule(ms, run) {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
      ready() {
        // Report only after completed bytes are published to SAB so main thread switches on that exact frame.
        void engine?.flush().then(() => {
          if (firstScreens.get(mountId) === screen) post({ t: "ready", mountId });
        });
      },
    });
    firstScreens.set(mountId, screen);
  }
  screen.activity();
}

function replaceScreen(engine: TerminalEngine, mountId: number) {
  engine.unmount(String(mountId));
  firstScreens.get(mountId)?.dispose();
  firstScreens.delete(mountId);
  replayPending.add(mountId);
}

function receive(key: string, record: DownstreamRecord) {
  if (record.kind === "hello") {
    const route = routeOf(key);
    route.revision = record.version;
    route.open = true;
    delete route.retryMs;
    for (const pending of route.outbox.splice(0)) transmit(route, pending);
    for (const [id, routeKey] of mountRoutes) if (routeKey === key) mounts.get(id)?.negotiated();
    return;
  }
  if (record.kind === "end") {
    const route = routeOf(key);
    const link = route.link;
    route.link = undefined;
    closed(route, record.reason);
    if (link && link !== "requested") link.close();
    return;
  }
  if (!engine) {
    early.push({ route: key, record });
    return;
  }
  switch (record.kind) {
    case "mounted": {
      if (
        (routes.get(key)?.revision ?? 0) < TERMINAL_RECORDS_RESUME_VERSION &&
        mounts.get(record.mountId)?.legacyMounted()
      )
        replaceScreen(engine, record.mountId);
      return;
    }
    case "resume_started": {
      if (mounts.get(record.mountId)?.resumeStarted(record)) replaceScreen(engine, record.mountId);
      else if (!record.snapshot) resumeReady.add(record.mountId);
      return;
    }
    case "file_uploaded":
      mounts.get(record.mountId)?.fileUploaded(record);
      return;
    case "paste":
      if (mounts.has(record.mountId))
        post({
          t: "paste",
          mountId: record.mountId,
          pasteId: record.pasteId,
          result: record.result,
        });
      return;
    case "output": {
      const mount = mounts.get(record.mountId);
      if (mount?.engineMounted && mount.accepts("output")) {
        mount.advance(record.data.length);
        const traces = mount.traceOutput();
        redraws.get(record.mountId)?.output(record.data);
        winches.get(record.mountId)?.output(record.data);
        engine.write(
          String(record.mountId),
          record.data,
          traces ? { transfer: true, traces } : TRANSFER_OUTPUT,
        );
        watchFirstScreen(record.mountId);
      }
      return;
    }
    case "size": {
      const mount = mounts.get(record.mountId);
      if (!mount) return;
      mount.size(record.cols, record.rows);
      if (resumeReady.delete(record.mountId)) post({ t: "ready", mountId: record.mountId });
      // PTY size changed (program redrew on SIGWINCH after takeover): check redraw completion with the same cadence and report ready again.
      const previous = ptySizes.get(record.mountId);
      ptySizes.set(record.mountId, { cols: record.cols, rows: record.rows });
      redraws.get(record.mountId)?.size({ cols: record.cols, rows: record.rows });
      winchOf(record.mountId).size({ cols: record.cols, rows: record.rows });
      // Size allocates an empty screen. Keep a retained frame until this stream sends
      // replay bytes. Core sends replay data even when the terminal has no visible text.
      if (replayPending.has(record.mountId)) return;
      if (previous && (previous.cols !== record.cols || previous.rows !== record.rows)) {
        firstScreens.get(record.mountId)?.dispose();
        firstScreens.delete(record.mountId);
      }
      watchFirstScreen(record.mountId);
      return;
    }
    case "control":
      mounts.get(record.mountId)?.control(record);
      return;
    case "input_receipt":
      mounts.get(record.mountId)?.receipt(record);
      return;
    case "unmounted": {
      // Unmount reply from the old stream during restart does not count (mount remains active).
      const { mountId, reason } = record;
      const mount = mounts.get(mountId);
      if (!mount?.unmounted()) return;
      function finish() {
        if (mounts.get(mountId) !== mount) return;
        forget(mountId);
        post({ t: "unmounted", mountId, reason });
      }
      if (reason === "terminal_ended" && finalScreens.has(mountId)) {
        // Host daemon flushed the ordered output. Wait for the parser to publish it before unmounting.
        void engine.flush().then(finish, finish);
      } else finish();
      return;
    }
  }
}

function handle(message: ToChannel) {
  switch (message.t) {
    case "link":
      connect(message.route, message.link);
      return;
    case "init":
      if (engine) return;
      engine = createTerminalEngine({
        module: message.module,
        spawn() {
          const worker = new Worker(new URL("./parse-worker.ts", import.meta.url), {
            type: "module",
            name: "sigo-terminal-parse",
          });
          return {
            postMessage: (data, transfer) => worker.postMessage(data, transfer ?? []),
            listen: (handler) => worker.addEventListener("message", (event) => handler(event.data)),
            terminate: () => worker.terminate(),
          };
        },
        onEvent(event) {
          if (event.kind === "screen")
            post({ t: "screen", mountId: Number(event.id), buffer: event.buffer });
          else if (event.kind === "clipboard" && event.target === "standard")
            post({ t: "clipboard", mountId: Number(event.id), text: event.text });
          else if (event.kind === "answer") mounts.get(Number(event.id))?.answer(event.data);
          else if (event.kind === "remount") for (const id of event.ids) restart(Number(id));
          else if (event.kind === "tracedFrame") {
            const mountId = Number(event.id);
            if (mounts.has(mountId))
              post({ t: "tracedFrame", mountId, frame: event.frame, traces: event.traces });
          } else if (event.kind === "image") {
            const { kind: _kind, id, ...pixels } = event;
            post({ t: "kittyImage", mountId: Number(id), ...pixels }, [pixels.rgba.buffer]);
          }
        },
      });
      for (const { route, record } of early.splice(0)) receive(route, record);
      return;
    case "mount": {
      if (mounts.has(message.mountId)) return;
      const { mountId } = message;
      const id = String(mountId);
      const key = message.environmentId;
      mountRoutes.set(mountId, key);
      if (message.retainScreen) replayPending.add(mountId);
      if (message.retainFinalScreen) finalScreens.add(mountId);
      tiers.mount(mountId, message.visible);
      const mount = new ChannelMount(
        mountId,
        message.visible,
        { environmentId: message.environmentId, coreId: message.coreId, address: message.address },
        {
          send: (record) => send(key, record),
          post,
          mountEngine: (grid) => {
            engine?.mount(id, {
              ...grid,
              history: tiers.tier(mountId) ?? "recent",
              trackOutputCwd: message.trackOutputCwd,
              ...(message.sizeHint && { sizeHint: message.sizeHint }),
              // Hidden and not presized yet: skip captures at the core's unheld grid (SIGO-524 follow-up M1).
              deferCapture:
                message.deferCapture === true &&
                !mount.visible &&
                !mount.sized &&
                !captureReleased.has(mountId),
            });
            const cell = cells.get(mountId);
            if (cell) engine?.setCellSize(id, cell.width, cell.height);
            if (focusedMountId === mountId) engine?.setPriority(id);
          },
          resizeEngine: (grid) => engine?.resize(id, grid.cols, grid.rows),
          revision: () => routes.get(key)?.revision,
          initialGrid: message.initialGrid,
        },
      );
      mounts.set(mountId, mount);
      mount.open();
      return;
    }
    case "unmount": {
      const key = mountRoutes.get(message.mountId);
      if (!mounts.has(message.mountId) || key === undefined) return;
      forget(message.mountId);
      const route = routes.get(key);
      if (!route) return;
      if (route.open) transmit(route, { kind: "unmount", mountId: message.mountId });
      else {
        for (let index = route.outbox.length - 1; index >= 0; index -= 1) {
          const queued = route.outbox[index];
          if (queued && "mountId" in queued && queued.mountId === message.mountId)
            route.outbox.splice(index, 1);
        }
      }
      return;
    }
    case "visibility": {
      const mount = mounts.get(message.mountId);
      if (!mount) return;
      mount.setVisible(message.visible);
      if (message.visible && mount.engineMounted) engine?.capture(String(message.mountId));
      if (!message.visible && focusedMountId === message.mountId) {
        focusedMountId = undefined;
        engine?.setPriority(undefined);
      }
      for (const [id, tier] of tiers.visibility(message.mountId, message.visible))
        if (mounts.get(id)?.engineMounted) engine?.setHistory(String(id), tier);
      return;
    }
    case "focus":
      if (mounts.has(message.mountId)) prioritize(message.mountId);
      return;
    case "take": {
      const mount = mounts.get(message.mountId);
      if (!mount) return;
      if (mount.visible) prioritize(message.mountId);
      mount.take(message.takeId, { cols: message.cols, rows: message.rows });
      if (mount.engineMounted) engine?.capture(String(message.mountId));
      return;
    }
    case "capture": {
      const mount = mounts.get(message.mountId);
      if (!mount) return;
      if (mount.engineMounted) engine?.capture(String(message.mountId));
      else captureReleased.add(message.mountId);
      return;
    }
    case "resize": {
      const mount = mounts.get(message.mountId);
      if (mount?.resize({ cols: message.cols, rows: message.rows }) && mount.engineMounted)
        engine?.capture(String(message.mountId));
      return;
    }
    case "cell": {
      const mount = mounts.get(message.mountId);
      if (!mount) return;
      cells.set(message.mountId, { width: message.width, height: message.height });
      if (mount.engineMounted)
        engine?.setCellSize(String(message.mountId), message.width, message.height);
      mount.setCell(message.width, message.height);
      return;
    }
    case "redraw":
      if (mounts.has(message.mountId))
        watchRedraw(message.mountId, { cols: message.cols, rows: message.rows });
      return;
    case "input": {
      const mount = mounts.get(message.mountId);
      if (mount) {
        prioritize(message.mountId);
        if (message.guardedId !== undefined)
          mount.guardedInput(message.guardedId, message.data, message.heldEpoch);
        else mount.input(message.data, message.trace, message.local);
      } else if (message.guardedId !== undefined) {
        post({
          t: "guardedInput",
          mountId: message.mountId,
          guardedId: message.guardedId,
          result: "aborted",
        });
      }
      return;
    }
    case "fileUpload": {
      const mount = mounts.get(message.mountId);
      if (mount) mount.uploadFile(message);
      else
        post({
          t: "fileUploaded",
          mountId: message.mountId,
          pasteId: message.pasteId,
          status: { result: "rejected" },
        });
      return;
    }
    case "image": {
      const mount = mounts.get(message.mountId);
      if (mount) {
        prioritize(message.mountId);
        mount.image(message);
      } else
        post({
          t: "paste",
          mountId: message.mountId,
          pasteId: message.pasteId,
          result: "rejected",
        });
      return;
    }
    case "dropUnsent":
      mounts.get(message.mountId)?.dropUnsent();
      return;
    case "pasteCancel":
      mounts.get(message.mountId)?.cancelPaste(message.pasteId);
      return;
    case "history":
    case "search":
      query(message);
      return;
  }
}

/** Local history and search (SIGO-287): read from engine and post result with SAB frame number back to main thread. */
function query(message: Extract<ToChannel, { t: "history" | "search" }>) {
  const mount = mounts.get(message.mountId);
  if (!engine || !mount?.engineMounted) {
    post({ t: "failed", req: message.req });
    return;
  }
  const id = String(mount.id);
  if (message.t === "history")
    engine.history(id, message.start, message.count).then(
      (history) => {
        const reply: FromChannel = { t: "history", req: message.req, ...history };
        scope.postMessage(reply, [history.cells.buffer, history.extras.buffer]);
      },
      () => post({ t: "failed", req: message.req }),
    );
  else
    engine
      .search(id, message.needle, { caseSensitive: message.caseSensitive, limit: message.limit })
      .then(
        (found) => post({ t: "search", req: message.req, ...found, matches: [...found.matches] }),
        () => post({ t: "failed", req: message.req }),
      );
}

scope.addEventListener("message", (event) => {
  const parsed = toChannelSchema.safeParse(event.data);
  if (parsed.success) handle(parsed.data);
});
