import type { TerminalView } from "@sigo/terminal-view";

import type { AttachTerminalViewport } from "../terminal-viewport.ts";
import type { LocalMountEvent } from "./local-channel.ts";
import type { LocalVtAttention } from "./local-vt-attention.ts";
import type { LocalVtInput } from "./local-vt-input.ts";
import type { LocalVtPorts } from "./local-vt-link.ts";
import type { ScreenModel } from "./screen-model.ts";
import type { StreamMountPolicy } from "./stream-mount-policy.ts";

// Screen lifecycle outcomes for a local terminal pane: retained peek screens, remount with backoff, and
// revocation clearing the screen. The stream owns mount state; these handlers apply the policy plan.

export interface LifecycleHost {
  readonly ports: LocalVtPorts;
  readonly policy: StreamMountPolicy;
  readonly input: () => LocalVtInput;
  readonly attention: () => LocalVtAttention;
  readonly mountWhenReady: () => void;
  readonly showScreen: (buffer: SharedArrayBuffer) => void;
  readonly heldScreen: () => SharedArrayBuffer | undefined;
  setHeldScreen: (buffer: SharedArrayBuffer | undefined) => void;
  readonly view: () => TerminalView | undefined;
  readonly model: () => ScreenModel | undefined;
  readonly detachViewport: () => ReturnType<AttachTerminalViewport> | undefined;
  readonly detach: () => void;
  readonly releaseLease: () => void;
  readonly stopFollowing: () => void;
  readonly settleRetained: () => void;
  setFinished: () => void;
  readonly reconnecting: () => boolean;
  setReconnecting: (reconnecting: boolean) => void;
  readonly beginRecovery: () => void;
  readonly retryTimer: () => ReturnType<typeof setTimeout> | undefined;
  setRetryTimer: (timer: ReturnType<typeof setTimeout> | undefined) => void;
  readonly attach: () => void;
  readonly leaseMounted: () => boolean | undefined;
  readonly hasLease: () => boolean;
  readonly clearScreen: () => void;
}

export function applyUnmounted(
  host: LifecycleHost,
  reason: Extract<LocalMountEvent, { t: "unmounted" }>["reason"],
): void {
  const { ports } = host;
  host.input().settlePastes();
  host.attention().cancelRedraws();
  const plan = host.policy.unmounted(reason, ports.viewer.visible);
  if (plan.kind === "remount-later") return reconnectLater(host);
  if (plan.kind === "finish-peek" && ports.peek) {
    host.setFinished();
    const held = host.heldScreen();
    if (held) host.showScreen(held);
    host.mountWhenReady();
    const view = host.view();
    const model = host.model();
    model?.sync();
    const retained = Boolean(view && model && model.screenStamp().frame > 0);
    if (retained && view) {
      host.detach();
      host.releaseLease();
      host.stopFollowing();
      view.cancelComposition();
      view.setInputEnabled(false);
      host.detachViewport()?.reveal();
      view.refresh();
    }
    ports.peek.onEnd(retained);
    ports.setStatus("unavailable");
    if (!retained) ports.viewer.disconnect();
    return;
  }
  if (plan.kind !== "close") return;
  if (plan.expireHidden) ports.expireHidden();
  ports.setStatus(plan.status);
  ports.viewer.disconnect();
}

export function applyEnded(host: LifecycleHost, reason: string): void {
  const { ports } = host;
  host.input().settlePastes();
  const plan = host.policy.ended(reason, ports.viewer.visible);
  if (plan.kind === "clear") {
    // An ended session clears its screen and needs an explicit retry with the new session.
    // Loss of device trust retires the Environment instead.
    host.clearScreen();
    ports.setStatus(plan.revoked ? "closed" : "error");
    if (plan.revoked) ports.remote?.revoked?.();
    ports.viewer.disconnect();
    return;
  }
  if (plan.kind === "remount-later") return reconnectLater(host);
  if (plan.expireHidden) ports.expireHidden();
  ports.setStatus("closed");
  ports.viewer.disconnect();
}

/** Remount in place, keeping the last painted screen until the new mount has a frame. */
export function reconnectLater(host: LifecycleHost): void {
  const { ports } = host;
  host.detach();
  if (ports.signal.aborted || host.retryTimer() !== undefined) return;
  if (!host.reconnecting()) {
    host.setReconnecting(true);
    host.beginRecovery();
    ports.setStatus("closed");
    ports.reportViewers([]);
    ports.onDrop();
  }
  host.setRetryTimer(
    setTimeout(() => {
      host.setRetryTimer(undefined);
      if (!host.hasLease() || host.leaseMounted()) host.attach();
    }, host.policy.nextRetryDelay()),
  );
}

/** A remounting pane keeps its shown screen until the new mount's first frame arrives. */
export function retainsScreen(
  policy: StreamMountPolicy,
  model: ScreenModel | undefined,
  view: TerminalView | undefined,
  reconnecting: boolean,
): boolean {
  return policy.retainsScreen({
    screen: Boolean(model),
    view: Boolean(view),
    reconnecting,
  });
}

export interface ReadyInput {
  readonly ports: LocalVtPorts;
  readonly address: string;
  readonly drawn: () => { cols: number; rows: number } | undefined;
  readonly firstScreen: () => boolean;
  readonly reconnecting: () => boolean;
  setReconnecting: (reconnecting: boolean) => void;
  readonly attention: () => LocalVtAttention;
}

/** First screen arrived and (when preparing) PTY matches pane size: tell mount policy it is ready to switch. */
export function reportStreamReady(input: ReadyInput): void {
  const { ports } = input;
  if (!input.firstScreen() || !ports.viewer.terminal) return;
  // The restored window can reveal an observed screen even when another pane owns its PTY grid.
  ports.viewport()?.setAttribute("data-update-frame-ready", "");
  if (!input.attention().settlePrepared()) return;
  if (input.reconnecting()) {
    input.setReconnecting(false);
    const view = ports.viewer.terminal;
    const drawn = input.drawn();
    if (drawn) view?.resize(drawn.cols, drawn.rows);
    view?.refresh();
    ports.viewer.painted = true;
    ports.setStatus("viewing");
    input.attention().claim("passive");
    // Terminal stream is already live over the Secure channel; wake any sleeping Environment projection backoff so remote panes unpause immediately (SIGO-770).
    if (ports.remote) ports.onDrop();
  }
  ports.remote?.policy.screenReady(input.address, true);
  ports.peek?.onReady();
}
