import type { ConversationState } from "@sigo/conversations/client";
import {
  CLAUDE_CODE_APP,
  CODEX_APP,
  type ConversationCommand,
  type ConversationImageFailure,
  type ConversationSendFailure,
  type ConversationUnavailableReason,
} from "@sigo/conversations/contract";
import { useConversation } from "@sigo/conversations/headless";
import type { TerminalImageType, TerminalReference } from "@sigo/terminals/contract";
import { useState } from "react";

import type { PaneCardView } from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import {
  readViewportPreference,
  removeViewportPreference,
  saveViewportPreference,
} from "../settings/viewport-preferences.ts";
import { getConversationsClient } from "./conversations-channel-registry.ts";
import { chatUnavailableCopy } from "./pane-chat.tsx";

export interface PaneChat {
  /** The view to show: Chat only while it is chosen and the terminal still has a Chat source. */
  readonly view: PaneCardView;
  readonly available: boolean;
  /** Why Chat is disabled in the pane menu (meaningful only while `available` is false). */
  readonly reason: string;
  readonly setView: (view: PaneCardView) => void;
  readonly conversation: ConversationState;
  /** Opens the conversation again after an error. */
  readonly retry: () => void;
  /** Types a message into the terminal (paste plus Enter) while its Chat shows. */
  readonly send: (text: string) => Promise<"sent" | ConversationSendFailure>;
  /** Saves an image pasted into the composer next to the terminal; resolves with its quoted path. */
  readonly uploadImage: ChatImageUpload;
  /** The agent's slash commands for the composer's `/` menu. */
  readonly commands: () => Promise<readonly ConversationCommand[]>;
  /** Asks for the page of messages before the earliest one shown. */
  readonly loadOlder: () => void;
}

export type ChatImageUpload = (
  image: { readonly type: TerminalImageType; readonly bytes: Uint8Array },
  signal: AbortSignal,
) => Promise<{ readonly path: string } | ConversationImageFailure>;

/**
 * Why a terminal has no Chat source, or undefined when it has one (ADR-0012): Claude Code always, Codex only when Sigo
 * launched it with the Chat hook. Compares the raw `status.app`, not the display label.
 */
export function missingChatSource(
  app: string | null | undefined,
  chatHook: boolean,
): ConversationUnavailableReason | undefined {
  if (app === CLAUDE_CODE_APP) return undefined;
  if (app === CODEX_APP) return chatHook ? undefined : "not_launched_by_sigo";
  return app ? "unsupported_agent" : "not_agent_terminal";
}

/**
 * A pane's Chat view (ADR-0012): which view shows, whether Chat can be chosen, and the conversation. The
 * conversation is subscribed only while Chat is showing, so Companion tails transcripts for visible panes only.
 * Choosing Chat is remembered on this device under `viewKey` (stored as `1`; Terminal, the default, removes it), so
 * the pane opens on Chat again after a reload or reconnect, once its agent reports in.
 */
export function usePaneChat(
  client: EnvironmentClient,
  reference: TerminalReference,
  live: boolean,
  app: string | null | undefined,
  /** Sigo launched this Codex with the Chat hook (the directory's `chatHook`). */
  chatHook: boolean,
  viewKey?: string,
): PaneChat {
  const [chosen, setChosen] = useState<PaneCardView>(() =>
    readViewportPreference(viewKey, 0) === 1 ? "chat" : "terminal",
  );
  const setView = (view: PaneCardView) => {
    setChosen(view);
    if (view === "chat") saveViewportPreference(viewKey, 1);
    else removeViewportPreference(viewKey);
  };
  const desktop = useDesktopBridge();
  const missing = missingChatSource(app, chatHook);
  const available = live && missing === undefined;
  const shown = chosen === "chat" && available;
  // The registry caches one client per Environment, so this lookup is idempotent.
  const conversations = shown ? getConversationsClient(client, desktop) : undefined;
  const conversation = useConversation(conversations, reference);
  return {
    view: shown ? "chat" : "terminal",
    available,
    reason: chatUnavailableCopy(missing ?? "unsupported_agent"),
    setView,
    conversation,
    retry: () => conversations?.retry(reference),
    send: (text) => conversations?.send(reference, text) ?? Promise.resolve("not_open"),
    uploadImage: (image, signal) =>
      conversations?.uploadImage(reference, image, signal) ?? Promise.resolve("not_open"),
    commands: () => conversations?.commands(reference) ?? Promise.resolve([]),
    loadOlder: () => conversations?.loadOlder(reference),
  };
}
