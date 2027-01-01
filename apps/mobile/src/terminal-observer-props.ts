// Public props of the mobile terminal observer (phone stack and iPad detail column).
import type { Dispatch, ReactNode, SetStateAction } from "react";

import type { EnvironmentConnection } from "./environment/connection.ts";
import type { MobileEnvironmentProjectionState } from "./environment/environment-projection.ts";
import type { AccessRefusal } from "./environment/join.ts";
import type { PageHeader } from "./page-header/page-header.ts";
import type { TerminalReach } from "./terminal-connection-banner.tsx";
import type { TerminalLink } from "./terminal-link.ts";
import type { TerminalDestinations, TerminalViewSwitch } from "./terminal-tools-menu.tsx";
import type { TerminalModes } from "./ui/index.ts";

export interface TerminalObserverProps {
  link: TerminalLink;
  environment: EnvironmentConnection;
  /** Connection and four-scope status from the shared Environment projection stream; falls back to the single-pane observing stream when omitted. */
  environmentState?: MobileEnvironmentProjectionState | undefined;
  /** Whether this view is visible in the foreground; when false, aborts the observing stream to save power while keeping the native view mounted with the last frame. */
  active?: boolean | undefined;
  /** The name of the computer it runs on, for the notes. */
  computer?: string | undefined;
  /** The name of the agent in it; left out for a shell. */
  agent?: string | undefined;
  /** Whether a shell waits for a command, so nothing else reads the keys. */
  shell?: boolean | undefined;
  /** Why nothing arrives, when this device knows it by itself. */
  reach?: TerminalReach | undefined;
  /** What the agent asks and the way on after the answer, over the keys while nobody types. */
  ask?: ReactNode;
  /** Optional controlled composer draft; when omitted, TerminalObserver binds to the in-memory terminal draft store. */
  draft?: string | undefined;
  setDraft?: Dispatch<SetStateAction<string>> | undefined;
  replyUnconfirmed: boolean;
  setReplyUnconfirmed: (unconfirmed: boolean) => void;
  clipboardFeedback: {
    pasteNotice: string;
    setPasteNotice: (message: string) => void;
  };
  /** Environment no longer accepts this device: includes refusal reason; treated as "credentials not accepted" when only 401 is given. */
  onAccessRequired: (reason?: AccessRefusal) => void;
  onViewing?: ((viewing: boolean) => void) | undefined;
  /** User tapped "Reconnect"; keeps this component mounted and preserves the native frame while re-establishing the observing stream. */
  onRetry: () => void;
  /** Incremented on each user reconnect to trigger stream reattachment without changing key, keeping the previous frame in the native view. */
  reconnectToken?: number | undefined;
  /**
   * Native bar (title and place subtitle) from the shell; the observer adds `More` and declares it to the
   * stack host (phone stack, or the iPad detail column).
   */
  pageHeader?: PageHeader | undefined;
  viewSwitch?: TerminalViewSwitch | undefined;
  destinations?: TerminalDestinations | undefined;
  /** The way out while the computer does not answer. */
  onHome?: (() => void) | undefined;
  /** The way out of a terminal that cannot be opened any more. */
  onSpaces?: (() => void) | undefined;
  /** iPad right pane: no way back, the list stays visible. */
  tablet?: boolean;
  /** Phone landscape with the keyboard open: the bar is hidden (see `pageHeader.hidden`) and More moves to a compact row. */
  headerHidden?: boolean;
  visible?: boolean;
  /**
   * Screen and input modes reported by the native terminal view, including whether a full-screen program holds the
   * alternate screen. Called once after the first replay is parsed and then on every change.
   */
  onTerminalModes?: ((modes: TerminalModes) => void) | undefined;
}
