import type { TerminalView } from "@sigo/terminal-view";
import type {
  ControlHolder,
  FileUploadStatus,
  InboxEntry,
  TerminalGrid,
  TerminalReference,
} from "@sigo/terminals/contract";
import type { ReactNode, RefObject } from "react";

import type { EnvironmentClient } from "../environment/environment-api.ts";
// Shared types and pure calculations for terminal observation Panes: connection status, Pane connection object, takeover checks, and grid sizing.
// Lifecycle lives in terminal-session.ts; data channel, input, and Take control live in local-vt/local-vt-link.ts (ADR-0028).
import type { TerminalFilePasteHandler } from "../files/terminal-file-upload.ts";
import type { terminalLook } from "../settings/terminal-appearance.ts";
import type { TargetLoss } from "./machine-target-status.ts";
import type { PaneConnection } from "./pane-chrome.tsx";
import type { WorkbenchTerminalSession } from "./terminal-runtime/workbench-terminal-session.ts";
import type { PaneFontSize } from "./use-pane-font-size.ts";
import type { PanePosition } from "./workbench-position.ts";

/** Overlay session policy: Peek stays passive until input, whereas Scratch takes control on open (Decision 0113). */
export interface PeekSessionPolicy {
  readonly onOwnership: (owned: boolean) => void;
  readonly onEnd: (retained: boolean) => void;
  readonly onReady: () => void;
  /** When true (Scratch terminal), opening counts as attention and immediately takes control at the sheet size. */
  readonly takeControlOnOpen?: boolean | undefined;
}

export type ViewStatus = PaneConnection;

/** Snapshot of a terminal's control ownership and epoch for guarded paste conflict detection (SIGO-431). */
export interface TerminalControlSnapshot {
  readonly owner: "none" | "self" | "other";
  readonly epoch: number;
  readonly holder?: ControlHolder | undefined;
}

export interface GuardedPasteOptions {
  /** Control snapshot captured when the user initiated selection/drag/menu; aborts if another device took control since. */
  readonly expectedControl?: TerminalControlSnapshot | undefined;
  /** File upload can commit only under the lease captured before any bytes were sent. */
  readonly heldEpoch?: number;
}

export type GuardedPasteResult =
  | { readonly status: "sent" }
  | {
      readonly status: "aborted";
      readonly reason: "taken_over" | "unavailable" | "too_large";
      readonly holder?: ControlHolder | undefined;
    }
  | { readonly status: "unknown" };

/** Notice that another device just typed: who holds control and whether to show the takeover banner (only when this device previously held control). */
export interface TakeoverNotice {
  holder: ControlHolder | undefined;
  banner: boolean;
}

export type FileLandingResult = Exclude<FileUploadStatus, { result: "progress" }>;

/** Control was lost before submitting a file path. The new holder may arrive in a later record. */
export class TerminalFileControlChange {
  readonly control: Promise<TerminalControlSnapshot | undefined>;

  constructor(control: Promise<TerminalControlSnapshot | undefined>) {
    this.control = control;
  }
}

export interface TerminalFileUploadBinding {
  readonly signal: AbortSignal;
  getControlSnapshot(): TerminalControlSnapshot;
  upload(file: File, onProgress: (received: number) => void): Promise<FileLandingResult>;
  insert(text: string): Promise<GuardedPasteResult>;
  dispose(): void;
}

export interface ViewerConnection {
  /** Environment API for the terminal's Computer. */
  client: EnvironmentClient;
  signal: AbortSignal;
  visible: boolean;
  /** Incremented on each visibility change: async operations (paste) use this to tell whether the Pane was hidden after starting. */
  visibilityRevision: number;
  /** In the target slot during window handoff: mount and draw only, not foreground-visible. */
  preparing?: boolean;
  /** Incremented whenever uncommitted input is invalidated (hiding the Pane, suspending input). */
  inputRevision?: number;
  cancelClipboard?: () => void;
  /** Stream ended while hidden: reconnect when shown again. */
  reconnectOnShow?: boolean;
  disconnect: () => void;
  terminal?: TerminalView;
  /** Palette when the terminal was created; reconnect and repaint with new colors when palette changes while idle. */
  look?: ReturnType<typeof terminalLook>;
  /** View is mounted and the first screen has arrived. */
  painted?: boolean;
  /** Terminal over the data channel (sole display path since SIGO-285): set once attached to the screen. */
  localVt?: {
    /**
     * Image paste over the data channel (SIGO-288): returns whether the path was written; upload, format, or path failures throw ImagePasteFailure.
     * `bracketed` is DEC 2004 at initiation; aborting `signal` cancels an uncommitted paste.
     */
    pasteImage(
      image: Blob,
      bracketed: boolean,
      signal: AbortSignal,
      isCurrent: () => boolean,
    ): Promise<"written" | "unsent">;
    /** Current control ownership snapshot for guarded paste conflict checks (SIGO-431). */
    controlSnapshot(): TerminalControlSnapshot;
    captureMount(): () => boolean;
    bindFileUpload(
      expected: TerminalControlSnapshot,
      signal: AbortSignal,
      originFocus?: Element,
    ): TerminalFileUploadBinding | undefined;
    /**
     * Guarded single-line text paste over the terminal data channel (ADR-0028, Decision 0012, SIGO-431):
     * strips CR/LF so Enter is never pressed, implicitly takes control when Observing, and aborts without
     * retrying or mis-sending if another device takes control right before send.
     */
    guardedPaste(text: string, options?: GuardedPasteOptions): Promise<GuardedPasteResult>;
    /**
     * Entry point for "Pane became visible" (SIGO-291, ADR-0016): passive attention, so `true` only fills a vacant terminal no other viewer
     * resized (Take control + RESIZE without waiting for a receipt); keyboard focus on the Pane is what claims a held terminal. Background
     * mounts (`false`) do not take control or alter another holder's PTY size. Persistent mount and Tab switching (SIGO-290) call this when
     * the Pane actually enters the screen.
     */
    visibilityChanged(visible: boolean): void;
    /** Theme or terminal scheme changed: report the new default colors core answers color queries with (OSC 10/11/12). */
    colorsChanged(): void;
    /** Font size or family changed: cell size changed while Pane size did not; reflow cols/rows to the new cell size (and resize PTY if holding control). */
    cellChanged(): void;
    /** Shell viewport mounted or unmounted (runtime-owned session, ADR-0049): rebind the scroll viewport, stage measurement, and resize observation. */
    viewportChanged(): void;
    /** Retry a disconnected mount without clearing the last displayed frame. */
    retry?(): boolean;
    /** Can Redraw when holding control and visible. */
    canRedraw(): boolean;
    /** Trigger a full-screen program Redraw (temporarily decrement PTY rows by one then restore); returns false if not sent. */
    redraw(): boolean;
  };
}

/**
 * Chrome elements handed to the Pane frame: core's actual grid (omitted until dimensions arrive), control pill,
 * and the lost-connection bar when the remote Computer is unreachable (DeskStatePanes, placed at the Pane footer).
 */
export interface TerminalChrome {
  grid: ReactNode;
  control: ReactNode;
  /** "<Device> just typed" notice placed in the pane subtitle slot (DeskShell board). */
  otherInput?: ReactNode;
  /** Plain-text forms of the title bar items above for the canvas title bar (SIGO-529): other-input label, trailing caption, core grid. */
  otherInputText?: string | undefined;
  caption?: string | undefined;
  gridSize?: TerminalGrid | undefined;
  /** Takeover notice when another client took control, placed below the header bar. */
  banner: ReactNode;
  footer: ReactNode;
}

/** Props of the terminal observation Pane (`TerminalObserver`, terminal-observer.tsx). */
export interface TerminalObserverProps {
  reference: TerminalReference;
  title: string;
  inboxEntry?: InboxEntry | undefined;
  peek?: {
    readonly focusRoot: RefObject<HTMLElement | null>;
    readonly onOwnership: (owned: boolean) => void;
    readonly onEnd: (retained: boolean) => void;
    readonly retained?: boolean | undefined;
    readonly ready: boolean;
    readonly onReady: () => void;
    readonly onGrid: (grid: TerminalGrid | undefined) => void;
    readonly takeControlOnOpen?: boolean | undefined;
  };
  onConnectionEnd: () => void;
  /** Layout Pane: scroll position is persisted locally under this key; omitted in Terminal Peek. */
  viewportKey?: string;
  /** Per-Pane font size (from the Pane menu); falls back to appearance preferences when unset. */
  paneFont?: PaneFontSize | undefined;
  /** Layout Panes place size and control hints in their own header bar; Terminal Peek owns its own header. */
  frame?: (chrome: TerminalChrome, view: ReactNode) => ReactNode;
  localFilePaths: boolean;
  onPasteFiles?: TerminalFilePasteHandler;

  /**
   * Whether the outer Pane card is focused (decision 0023): terminal background follows card surface so the whole card brightens on focus change.
   * Terminal Peek has no Pane card.
   */
  cardFocused?: boolean;
  /** True when the outer Pane card is the sole visible pane on the tab stage (decision 0138), so surface re-applies on split/zoom changes. */
  cardSolo?: boolean | undefined;
  /**
   * Process exited (terminal ended in directory): stop connecting, keep the last frame visible when it exited, and omit control/disconnect notices;
   * the Pane provides the exit bar.
   */
  exited?: boolean;
  /** Focus requests route to the terminal by its Pane position in the shared layout. */
  pane?: PanePosition;
  /** Presence projection (SIGO-115): who else besides this client currently has this terminal open; reports empty on disconnect or unmount. */
  onViewers?: (viewers: readonly ControlHolder[]) => void;
  visible?: boolean;
  /** Whether this Pane's Tab/page is currently presented (false for hidden Tabs or hidden layers so relative-time timers stay disarmed). */
  presented?: boolean | undefined;
  /** Single Machine target failure: suspend only this Pane and preserve its last frame without affecting local or other targets. */
  targetLoss?: TargetLoss | undefined;
  /** Reconnect attach triggered by single Machine target recovery: follows first-frame/control gating and takeover arbitration. */
  recovered?: boolean | undefined;
  /**
   * Layout panes of the workbench (ADR-0049): the terminal session is owned by the WorkbenchTerminalRuntime and this card only adopts it
   * while shown (`session` is undefined until the runtime opens it). Omitted for Peek and standalone terminals, which own their session.
   */
  runtime?: { readonly session: WorkbenchTerminalSession | undefined } | undefined;
}

/** Environment supports neither WebGPU nor WebGL2: terminal cannot be rendered. */
export class TerminalRendererUnavailable extends Error {
  constructor() {
    super("Terminal renderer unavailable: this browser supports neither WebGPU nor WebGL2");
    this.name = "TerminalRendererUnavailable";
  }
}

/** Page is not cross-origin isolated (no SharedArrayBuffer): local terminal engine cannot run (ADR-0028). */
export class TerminalPresentationUnavailable extends Error {
  constructor() {
    super(
      "Cannot display terminal: this page is not cross-origin isolated and does not provide SharedArrayBuffer",
    );
    this.name = "TerminalPresentationUnavailable";
  }
}

/** Current surface of the outer Pane card (decision 0023); returns empty string outside a card (standalone terminal page). */
export function cardSurface(container: HTMLElement | null) {
  // Overlay hosts without a pane card (Scratch) opt in with `data-terminal-surface` and set `--pane-card-surface`.
  const card = container?.closest<HTMLElement>('[data-slot="pane-card"], [data-terminal-surface]');
  return card ? getComputedStyle(card).getPropertyValue("--pane-card-surface").trim() : "";
}

/**
 * This client currently has attention: page is in the foreground and window is focused. A precondition for any Take control (GLOSSARY
 * "Take control", ADR-0016); which events claim the grid is decided by the attention kind in `LocalVtAttention`. Caller separately checks
 * whether the Pane itself is visible (background-mounted Tabs do not count).
 */
export function hasAttention() {
  return document.visibilityState === "visible" && document.hasFocus();
}

/** After Take control, the terminal fills the viewport: viewport expands with the Pane area (no height cap), and cols/rows are derived from inner viewport size and cell metrics. */
export function preferredGrid(viewport: HTMLElement, terminal: TerminalView): TerminalGrid {
  const { width, height } = terminal.cellSize;
  if (!width || !height) return { cols: terminal.cols, rows: terminal.rows };
  // Subtract surrounding padding (host p-2).
  return {
    cols: Math.max(2, Math.floor((viewport.clientWidth - 16) / width)),
    rows: Math.max(2, Math.floor((viewport.clientHeight - 16) / height)),
  };
}
