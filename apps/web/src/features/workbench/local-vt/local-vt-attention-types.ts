import type { ControlHolder, TerminalGrid } from "@sigo/terminals/contract";
import type { Dispatch, SetStateAction } from "react";

import type { CanvasStage } from "../canvas-stage.ts";
import type { TakeoverNotice, ViewerConnection } from "../terminal-session-types.ts";
import type { LocalMount } from "./local-channel.ts";

/**
 * Why this pane asks for the grid. `user`: keyboard focus, pointer press, or input on this pane (always claims).
 * `passive`: mount, visibility, in-place presentation, window foregrounding (claims only a vacant terminal already at this size).
 */
export type Attention = "user" | "passive";

export interface AttentionPorts {
  readonly viewer: ViewerConnection;
  readonly inputOnly?: boolean | undefined;
  readonly onOwnership?: ((owned: boolean) => void) | undefined;
  readonly signal: AbortSignal;
  readonly stage?: CanvasStage | undefined;
  readonly viewport: () => HTMLDivElement | null;
  readonly host: () => HTMLDivElement | null;
  readonly setError: Dispatch<SetStateAction<string>>;
  readonly setNotice: Dispatch<SetStateAction<TakeoverNotice | undefined>>;
  readonly reportViewers: (viewers: readonly ControlHolder[]) => void;
  /** Auto-reattach after disconnect recovery (SIGO-257): yield on first attention if another device holds control. */
  readonly recovery?: boolean | undefined;
  /** Recovery gate: true until both the new first frame and current input ownership are ready. */
  readonly setRecoveryGated?: ((gated: boolean) => void) | undefined;
  /** Current stream mount (absent while a remote environment is unmounted or reconnecting). */
  readonly mount: () => LocalMount | undefined;
  /** PTY size reported by core. */
  readonly pty: () => TerminalGrid | undefined;
  /** Current grid of the local screen. */
  readonly drawn: () => TerminalGrid | undefined;
  /** Pending takeover during prepare failed: treat first screen as ready using the existing screen. */
  readonly reportReady: () => void;
}
