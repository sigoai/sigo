import type { ChatChangedFile, ChatEntry, ChatView } from "@sigo/conversations/headless";
import type * as React from "react";

import type { ChatComposerOptions } from "./chat-composer-options.ts";
import type { ChatNotice } from "./chat-notice.tsx";
import type { ChatToolOpen, RenderToolLines } from "./chat-tool-row.tsx";
import type { RequestCardProps } from "./request-card.tsx";

// Presentation shape for the chat view: describes only what the UI renders; callers map it from conversation logs (ADR-0012 data layer) or fixtures.

/** What the thread shows in place of the message list (decision 0091); `open` is the conversation itself. */
/** The folder an agent runs in, shown by its name with the full path as a tooltip, and the branch checked out there. */
export interface ChatWhere {
  readonly folder?: string | undefined;
  readonly branch?: string | undefined;
}

export type ChatStatus = "open" | "loading" | "notStarted" | "unavailable" | "error";

/** Data for the Request card; callbacks are supplied by ChatThread's `onKey` / `onTerminal`. */
export type ChatRequest = Omit<RequestCardProps, "onKey" | "onAnswer" | "onTerminal">;

/** The live row (decisions 0117, 0119, 0120): what the agent is doing now, then elapsed time and tokens. */
export interface ChatActivity {
  /** Such as `Editing request-card.tsx` (headless `chatStep`); `Thinking` when absent. */
  step?: string | undefined;
  /** Such as `1m 02s · 3.2k tokens`. */
  detail: string;
}

export interface ChatThreadProps {
  entries: readonly ChatEntry[];
  /** Replaces the message list while the conversation loads, has not started, or cannot be shown (default `open`). */
  status?: ChatStatus | undefined;
  /** The agent's identifier as core reports it (`status.app`), for its mark when no conversation has started. */
  agent?: string | null | undefined;
  /** Where the agent runs, said when no conversation has started: its folder and branch (decision 0148). */
  where?: ChatWhere | undefined;
  /** Body line of the `unavailable` / `error` message, such as the reason; each status has a default. */
  statusDetail?: string | undefined;
  /** `error` state's `Try again`; the button is hidden without it. */
  onRetry?: (() => void) | undefined;
  /** The request when the terminal is blocked, inside the composer (so not on a read-only thread); `options` pick its mode. */
  request?: ChatRequest | undefined;
  /** Send text from the composer (trimmed, non-empty). Sending takes control and writes to the same terminal (decisions 0012, 0032). Omit for a read-only thread: no composer is shown. */
  /**
   * While the agent works: the live row at the end of the stream, and the turn shows only its text; its calls so far
   * open under the row (decisions 0119, 0120).
   */
  activity?: ChatActivity | undefined;
  /**
   * The id of the plan whose task board is folded, so the fold lasts until that plan's turn ends (decision 0117). The
   * pane keeps it so it lasts across view switches; without `onTasksFolded` the thread keeps it itself.
   */
  tasksFolded?: string | undefined;
  onTasksFolded?: ((plan: string | undefined) => void) | undefined;
  /** Sends a composer message; resolving `false` (not sent) puts the text back ahead of anything typed since. */
  onSend?: ((text: string) => void | Promise<boolean>) | undefined;
  /** The last action that did not go through, above the composer; with `onDismissNotice` to put it away. */
  notice?: ChatNotice | undefined;
  onDismissNotice?: (() => void) | undefined;
  /** Normal or Detailed (decision 0150): `entries` already show it; Ctrl+O calls `onView` while Chat has focus. */
  view?: ChatView | undefined;
  onView?: ((view: ChatView) => void) | undefined;
  /** Renders `markdown` entries and compaction summaries; this library stays below the Markdown stack. */
  renderMarkdown?: ((text: string) => React.ReactNode) | undefined;
  /** Colours the lines of a file excerpt in an expanded tool row; they are drawn plain without it. */
  renderToolLines?: RenderToolLines | undefined;
  /** The composer's `@` files, images and `/` commands; each is left out without its callback. */
  composer?: ChatComposerOptions | undefined;
  /** Earlier messages are on their way: a row at the top says so (ADR-0012 pagination). */
  loadingOlder?: boolean | undefined;
  /** Asks for earlier messages when the list is scrolled near its top; absent once everything is shown. */
  onLoadOlder?: (() => void) | undefined;
  /** Opens a tool row's file in the file peek; without it, file and edit footers have no `Open` action. */
  onOpenFile?: ((open: ChatToolOpen) => void) | undefined;
  /** Draws an image a message was sent with, filling its thumbnail, over an image icon that shows until it loads. */
  renderImage?: ((path: string) => React.ReactNode) | undefined;
  /**
   * Copies a message's text from its hover actions; messages have no Copy without it. Resolves `false` when the copy
   * failed, so Copy keeps its icon instead of showing the check (decision 0148).
   */
  onCopy?: ((text: string) => Promise<boolean> | boolean) | undefined;
  /** Key or option pressed on the Request card. */
  onKey: (key: string) => void;
  /** Several questions answered on the Request card (decision 0141): each question's picked option keys, in order. */
  onAnswer?: ((picks: readonly (readonly string[])[]) => void) | undefined;
  /** Request card "Handle in terminal" action: switches back to the terminal view. */
  onTerminal: () => void;
  /** When embedded inside PaneCard, omit its own `surface-card` background to follow the card. */
  bare?: boolean;
  className?: string;
}

/** Renderers an entry view forwards to its nested entries. */
export type EntryRenderers = Pick<
  ChatThreadProps,
  "renderMarkdown" | "renderToolLines" | "onOpenFile" | "onCopy" | "renderImage"
> & {
  /** The changes card's Undo: sends the agent the message asking it to restore the files (decision 0150). */
  onUndo?: ((files: readonly ChatChangedFile[]) => void) | undefined;
};
