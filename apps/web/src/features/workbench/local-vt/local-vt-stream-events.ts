import { markPhase } from "@sigo/relay/client";
import type { TerminalRenderer } from "@sigo/terminal-renderer/client";
import { reconnectInputNotice } from "@sigo/terminals/client";
import type { TerminalGrid } from "@sigo/terminals/contract";

import { latencyTracer } from "../../dev-hud/dev-hud-runtime.ts";
import type { AttachTerminalViewport } from "../terminal-viewport.ts";
import type { LocalMountEvent } from "./local-channel.ts";
import type { LocalVtAttention } from "./local-vt-attention.ts";
import type { LocalVtInput } from "./local-vt-input.ts";
import type { LocalVtPorts } from "./local-vt-link.ts";
import type { StreamMountPolicy } from "./stream-mount-policy.ts";

type StreamEvent = Extract<LocalMountEvent, { t: "screen" | "ready" | "unmounted" | "end" }>;

export interface StreamEventHost {
  readonly renderer: TerminalRenderer;
  readonly ports: LocalVtPorts;
  readonly policy: StreamMountPolicy;
  readonly attention: () => LocalVtAttention;
  readonly input: () => LocalVtInput;
  readonly detachViewport: () => ReturnType<AttachTerminalViewport> | undefined;
  readonly reconnecting: () => boolean;
  setReconnecting: (reconnecting: boolean) => void;
  readonly setPty: (grid: TerminalGrid) => void;
  readonly gridChanged: (cols: number, rows: number) => void;
  readonly clipboard: (text: string) => void;
  readonly beginRecovery: () => void;
  readonly showScreen: (buffer: SharedArrayBuffer) => void;
  readonly heldScreen: () => SharedArrayBuffer | undefined;
  setHeldScreen: (buffer: SharedArrayBuffer | undefined) => void;
  readonly retainsScreen: () => boolean;
  readonly reportReady: () => void;
  readonly mountWhenReady: () => void;
  readonly markFirstScreen: () => void;
  readonly refreshView: () => void;
  readonly publishedFrame: ((frame: number, traces: readonly number[]) => void) | undefined;
  readonly unmounted: (reason: Extract<LocalMountEvent, { t: "unmounted" }>["reason"]) => void;
  readonly ended: (reason: string) => void;
}

// Mount event routing for a local terminal pane: takeover/input/clipboard delivery and the screen lifecycle.
// The stream owns mount state; this router only maps wire events onto it.

export class LocalVtStreamEvents {
  readonly #host: StreamEventHost;

  constructor(host: StreamEventHost) {
    this.#host = host;
  }

  route(event: LocalMountEvent): void {
    const host = this.#host;
    if (host.ports.signal.aborted) return;
    switch (event.t) {
      case "screen":
      case "ready":
      case "unmounted":
      case "end":
        return this.#stream(event);
      case "control":
        host.attention().control(event);
        if (
          (import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1") &&
          host.ports.remote &&
          event.owner === "self" &&
          event.take === "taken"
        )
          markPhase(host.ports.reference.environmentId, "terminal-control");
        if (host.ports.peek && !host.ports.peek.takeControlOnOpen)
          host.detachViewport()?.commitGrid(false);
        return;
      case "retake":
        return host.attention().retake();
      case "takeAborted":
        return host.attention().takeAborted(event.takeId);
      case "redrawn":
        return host.attention().cancelRedraws();
      case "winch":
        return host.attention().programRedraws(event.redraws);
      case "size":
        host.setPty({ cols: event.cols, rows: event.rows });
        return;
      case "grid":
        return host.gridChanged(event.cols, event.rows);
      case "traceSent":
        return latencyTracer().mark(event.trace, "send", event.at - performance.timeOrigin);
      case "traceReceipt":
        return latencyTracer().settleCore(
          event.trace,
          event.at === undefined ? undefined : event.at - performance.timeOrigin,
        );
      case "traceDropped":
        return latencyTracer().abandon(event.trace);
      case "traceEcho":
        return latencyTracer().mark(event.trace, "echo", event.at - performance.timeOrigin);
      case "tracedFrame":
        if (!host.heldScreen()) host.publishedFrame?.(event.frame, event.traces);
        return;
      case "recovering":
        host.input().settlePastes();
        host.attention().reset();
        host.beginRecovery();
        return;
      case "reconnectInput":
        return host.ports.setError(reconnectInputNotice[event.reason]);
      case "unsent":
        return host.ports.setError("Input was not sent.");
      case "unknown":
        return host.ports.setError("Input outcome unknown. Check the terminal first.");
      case "guardedInput":
        return host.input().guardedSettled(event.guardedId, event.result);
      case "fileUploaded":
        return host.input().fileUploaded(event.pasteId, event.status);
      case "paste":
        return host.input().pasted(event.pasteId, event.result);
      case "clipboard":
        return host.clipboard(event.text);
      case "kittyImage": {
        const { t: _t, mountId: _mountId, ...image } = event;
        return host.renderer.putKittyImage(image);
      }
    }
  }

  #stream(event: StreamEvent) {
    const host = this.#host;
    switch (event.t) {
      case "screen":
        // Remote terminal remounting (disconnect recovery or policy remount): keep old screen if already shown and swap once first frame arrives (avoids blank flash or partial frame).
        if (host.retainsScreen()) host.setHeldScreen(event.buffer);
        else host.showScreen(event.buffer);
        return host.mountWhenReady();
      case "ready":
        host.policy.firstScreen();
        host.markFirstScreen();
        if (
          (import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1") &&
          host.ports.remote
        )
          markPhase(host.ports.reference.environmentId, "terminal-first-frame");
        if (host.heldScreen()) {
          host.showScreen(host.heldScreen()!);
          host.setHeldScreen(undefined);
          host.refreshView();
        }
        return host.reportReady();
      case "unmounted":
        return host.unmounted(event.reason);
      case "end":
        return host.ended(event.reason);
    }
  }
}
