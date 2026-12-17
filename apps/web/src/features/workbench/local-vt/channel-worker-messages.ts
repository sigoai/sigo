import type { TerminalEngine } from "@sigo/terminal-vt/engine";
import {
  TERMINAL_RECORDS_RESUME_VERSION,
  type DownstreamRecord,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import type { StreamTransport } from "../../environment/stream-channel-transports.ts";
import { ChannelMount } from "./channel-mount.ts";
import type { FromChannel, ToChannel } from "./channel-protocol.ts";
import type { FirstScreen } from "./first-screen.ts";
import type { HistoryTiers } from "./history-tiers.ts";
import type { RedrawWait } from "./redraw-wait.ts";
import type { WinchResponse } from "./winch-response.ts";

export interface ChannelRoute {
  readonly key: string;
  link: StreamTransport | "requested" | undefined;
  open: boolean;
  readonly outbox: UpstreamRecord[];
  revision: number | undefined;
  retry?: ReturnType<typeof setTimeout>;
  retryMs?: number;
  recoveringSince?: number;
}

export interface ChannelWorkerState {
  readonly mounts: Map<number, ChannelMount>;
  readonly routes: Map<string, ChannelRoute>;
  readonly mountRoutes: Map<number, string>;
  readonly early: { route: string; record: DownstreamRecord }[];
  readonly tiers: HistoryTiers;
  readonly firstScreens: Map<number, FirstScreen>;
  readonly resumeReady: Set<number>;
  readonly replayPending: Set<number>;
  readonly finalScreens: Set<number>;
  readonly ptySizes: Map<number, { cols: number; rows: number }>;
  readonly cells: Map<number, { width: number; height: number }>;
  readonly redraws: Map<number, RedrawWait>;
  readonly captureReleased: Set<number>;
  readonly engine: () => TerminalEngine | undefined;
  readonly focused: {
    get(): number | undefined;
    set(id: number | undefined): void;
  };
  post(message: FromChannel, transfer?: Transferable[]): void;
  routeOf(key: string): ChannelRoute;
  transmit(route: ChannelRoute, record: UpstreamRecord): void;
  send(key: string, record: UpstreamRecord): void;
  closed(route: ChannelRoute, reason?: Extract<FromChannel, { t: "end" }>["reason"]): void;
  forget(id: number): void;
  restart(id: number): void;
  watchFirstScreen(mountId: number): void;
  watchRedraw(mountId: number, grid: { cols: number; rows: number }): void;
  winchOf(mountId: number): WinchResponse;
  prioritize(mountId: number): void;
}

export interface ChannelWorkerHandlers {
  receive(key: string, record: DownstreamRecord): void;
  handle(message: ToChannel): void;
}

export function createChannelHandlers(state: ChannelWorkerState): ChannelWorkerHandlers {
  function replaceScreen(engine: TerminalEngine, mountId: number) {
    engine.unmount(String(mountId));
    state.firstScreens.get(mountId)?.dispose();
    state.firstScreens.delete(mountId);
    state.replayPending.add(mountId);
  }

  function receive(key: string, record: DownstreamRecord) {
    const engine = state.engine();
    if (record.kind === "hello") {
      const route = state.routeOf(key);
      route.revision = record.version;
      route.open = true;
      delete route.retryMs;
      if (route.recoveringSince !== undefined) {
        console.debug("Terminal channel reconnected", {
          elapsedMs: Math.round(performance.now() - route.recoveringSince),
        });
        delete route.recoveringSince;
      }
      for (const pending of route.outbox.splice(0)) state.transmit(route, pending);
      for (const [id, routeKey] of state.mountRoutes)
        if (routeKey === key) state.mounts.get(id)?.negotiated();
      return;
    }
    if (record.kind === "end") {
      const route = state.routeOf(key);
      const link = route.link;
      route.link = undefined;
      state.closed(route, record.reason);
      if (link && link !== "requested") link.close();
      return;
    }
    if (!engine) {
      state.early.push({ route: key, record });
      return;
    }
    switch (record.kind) {
      case "mounted": {
        if (
          (state.routes.get(key)?.revision ?? 0) < TERMINAL_RECORDS_RESUME_VERSION &&
          state.mounts.get(record.mountId)?.legacyMounted()
        )
          replaceScreen(engine, record.mountId);
        return;
      }
      case "resume_started": {
        if (state.mounts.get(record.mountId)?.resumeStarted(record))
          replaceScreen(engine, record.mountId);
        else if (!record.snapshot) state.resumeReady.add(record.mountId);
        return;
      }
      case "file_uploaded":
        state.mounts.get(record.mountId)?.fileUploaded(record);
        return;
      case "paste":
        if (state.mounts.has(record.mountId))
          state.post({
            t: "paste",
            mountId: record.mountId,
            pasteId: record.pasteId,
            result: record.result,
          });
        return;
      case "output": {
        const mount = state.mounts.get(record.mountId);
        if (mount?.engineMounted && mount.accepts("output")) {
          mount.advance(record.data.length);
          const traces = mount.traceOutput();
          state.redraws.get(record.mountId)?.output(record.data);
          state.winchOf(record.mountId).output(record.data);
          engine.write(
            String(record.mountId),
            record.data,
            traces ? { transfer: true, traces } : { transfer: true },
          );
          state.watchFirstScreen(record.mountId);
        }
        return;
      }
      case "size": {
        const mount = state.mounts.get(record.mountId);
        if (!mount) return;
        mount.size(record.cols, record.rows);
        if (state.resumeReady.delete(record.mountId))
          state.post({ t: "ready", mountId: record.mountId });
        // PTY size changed (program redrew on SIGWINCH after takeover): check redraw completion with the same cadence and report ready again.
        const previous = state.ptySizes.get(record.mountId);
        state.ptySizes.set(record.mountId, { cols: record.cols, rows: record.rows });
        state.redraws.get(record.mountId)?.size({ cols: record.cols, rows: record.rows });
        state.winchOf(record.mountId).size({ cols: record.cols, rows: record.rows });
        // Size allocates an empty screen. Keep a retained frame until this stream sends
        // replay bytes. Core sends replay data even when the terminal has no visible text.
        if (state.replayPending.has(record.mountId)) return;
        if (previous && (previous.cols !== record.cols || previous.rows !== record.rows)) {
          state.firstScreens.get(record.mountId)?.dispose();
          state.firstScreens.delete(record.mountId);
        }
        state.watchFirstScreen(record.mountId);
        return;
      }
      case "control":
        state.mounts.get(record.mountId)?.control(record);
        return;
      case "input_receipt":
        state.mounts.get(record.mountId)?.receipt(record);
        return;
      case "unmounted": {
        // Unmount reply from the old stream during restart does not count (mount remains active).
        const { mountId, reason } = record;
        const mount = state.mounts.get(mountId);
        if (!mount?.unmounted()) return;
        function finish() {
          if (state.mounts.get(mountId) !== mount) return;
          state.forget(mountId);
          state.post({ t: "unmounted", mountId, reason });
        }
        if (reason === "terminal_ended" && state.finalScreens.has(mountId)) {
          // Host daemon flushed the ordered output. Wait for the parser to publish it before unmounting.
          void engine.flush().then(finish, finish);
        } else finish();
        return;
      }
    }
  }

  function handle(message: ToChannel) {
    const engine = state.engine();
    switch (message.t) {
      case "mount": {
        if (state.mounts.has(message.mountId)) return;
        const { mountId } = message;
        const id = String(mountId);
        const key = message.environmentId;
        state.mountRoutes.set(mountId, key);
        if (message.retainScreen) state.replayPending.add(mountId);
        if (message.retainFinalScreen) state.finalScreens.add(mountId);
        state.tiers.mount(mountId, message.visible);
        const mount = new ChannelMount(
          mountId,
          message.visible,
          {
            environmentId: message.environmentId,
            coreId: message.coreId,
            terminalId: message.address,
          },
          {
            send: (record) => state.send(key, record),
            post: (message) => state.post(message),
            mountEngine: (grid) => {
              state.engine()?.mount(id, {
                ...grid,
                history: state.tiers.tier(mountId) ?? "recent",
                trackOutputCwd: message.trackOutputCwd,
                ...(message.sizeHint && { sizeHint: message.sizeHint }),
                // Hidden and not presized yet: skip captures at the core's unheld grid (SIGO-524 follow-up M1).
                deferCapture:
                  message.deferCapture === true &&
                  !mount.visible &&
                  !mount.sized &&
                  !state.captureReleased.has(mountId),
              });
              const cell = state.cells.get(mountId);
              if (cell) state.engine()?.setCellSize(id, cell.width, cell.height);
              if (state.focused.get() === mountId) state.engine()?.setPriority(id);
            },
            resizeEngine: (grid) => state.engine()?.resize(id, grid.cols, grid.rows),
            revision: () => state.routes.get(key)?.revision,
            initialGrid: message.initialGrid,
          },
        );
        state.mounts.set(mountId, mount);
        mount.open();
        return;
      }
      case "unmount": {
        const key = state.mountRoutes.get(message.mountId);
        if (!state.mounts.has(message.mountId) || key === undefined) return;
        state.forget(message.mountId);
        const route = state.routes.get(key);
        if (!route) return;
        if (route.open) state.transmit(route, { kind: "unmount", mountId: message.mountId });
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
        const mount = state.mounts.get(message.mountId);
        if (!mount) return;
        mount.setVisible(message.visible);
        if (message.visible && mount.engineMounted)
          state.engine()?.capture(String(message.mountId));
        if (!message.visible && state.focused.get() === message.mountId) {
          state.focused.set(undefined);
          state.engine()?.setPriority(undefined);
        }
        for (const [id, tier] of state.tiers.visibility(message.mountId, message.visible))
          if (state.mounts.get(id)?.engineMounted) state.engine()?.setHistory(String(id), tier);
        return;
      }
      case "focus":
        if (state.mounts.has(message.mountId)) state.prioritize(message.mountId);
        return;
      case "take": {
        const mount = state.mounts.get(message.mountId);
        if (!mount) return;
        if (mount.visible) state.prioritize(message.mountId);
        mount.take(message.takeId, { cols: message.cols, rows: message.rows });
        if (mount.engineMounted) state.engine()?.capture(String(message.mountId));
        return;
      }
      case "capture": {
        const mount = state.mounts.get(message.mountId);
        if (!mount) return;
        if (mount.engineMounted) state.engine()?.capture(String(message.mountId));
        else state.captureReleased.add(message.mountId);
        return;
      }
      case "resize": {
        const mount = state.mounts.get(message.mountId);
        if (mount?.resize({ cols: message.cols, rows: message.rows }) && mount.engineMounted)
          state.engine()?.capture(String(message.mountId));
        return;
      }
      case "cell": {
        const mount = state.mounts.get(message.mountId);
        if (!mount) return;
        state.cells.set(message.mountId, { width: message.width, height: message.height });
        if (mount.engineMounted)
          state.engine()?.setCellSize(String(message.mountId), message.width, message.height);
        mount.setCell(message.width, message.height);
        return;
      }
      case "colors":
        state.mounts
          .get(message.mountId)
          ?.setColors({ fg: message.fg, bg: message.bg, cursor: message.cursor });
        return;
      case "redraw":
        if (state.mounts.has(message.mountId))
          state.watchRedraw(message.mountId, { cols: message.cols, rows: message.rows });
        return;
      case "input": {
        const mount = state.mounts.get(message.mountId);
        if (mount) {
          state.prioritize(message.mountId);
          if (message.guardedId !== undefined)
            mount.guardedInput(message.guardedId, message.data, message.heldEpoch);
          else mount.input(message.data, message.trace, message.local);
        } else if (message.guardedId !== undefined) {
          state.post({
            t: "guardedInput",
            mountId: message.mountId,
            guardedId: message.guardedId,
            result: "aborted",
          });
        }
        return;
      }
      case "fileUpload": {
        const mount = state.mounts.get(message.mountId);
        if (mount) mount.uploadFile(message);
        else
          state.post({
            t: "fileUploaded",
            mountId: message.mountId,
            pasteId: message.pasteId,
            status: { result: "rejected" },
          });
        return;
      }
      case "image": {
        const mount = state.mounts.get(message.mountId);
        if (mount) {
          state.prioritize(message.mountId);
          mount.image(message);
        } else
          state.post({
            t: "paste",
            mountId: message.mountId,
            pasteId: message.pasteId,
            result: "rejected",
          });
        return;
      }
      case "dropUnsent":
        state.mounts.get(message.mountId)?.dropUnsent();
        return;
      case "pasteCancel":
        state.mounts.get(message.mountId)?.cancelPaste(message.pasteId);
        return;
    }
    void engine;
  }

  return { receive, handle };
}
