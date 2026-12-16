import type { ConversationState } from "@sigo/conversations/client";
import {
  AGY_BRIDGE_APP,
  ANTIGRAVITY_APP,
  CLAUDE_CODE_APP,
  CODEX_APP,
  type ConversationAnswerFailure,
  type ConversationCommand,
  type ConversationEntry,
  type ConversationImageFailure,
  type ConversationSendFailure,
  type ConversationConfigFailure,
  type ConversationStopFailure,
  type ConversationUnavailableReason,
} from "@sigo/conversations/contract";
import { useConversation, useOfflineConversation } from "@sigo/conversations/headless";
import { createPersistedStore } from "@sigo/state";
import type { TerminalImageType, TerminalReference } from "@sigo/terminals/contract";
import { useMemo, useState } from "react";
import { z } from "zod";

import type { PaneCardView } from "../../ui/index.ts";
import { readDesktopBridge } from "../desktop/desktop-workbench.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import { desktopOfflineLease } from "../security/access-scopes.ts";
import { webOfflineSnapshot } from "../security/offline-snapshot.ts";
import {
  readViewportPreference,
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
  /** A command or request needs the terminal in this pane only. */
  readonly openTerminal: () => void;
  readonly conversation: ConversationState;
  /** The last known messages, read-only, while the live conversation is not open (Desktop only, SIGO-761). */
  readonly offlineEntries?: readonly ConversationEntry[] | undefined;
  /** The live conversation is only connecting, so the last known messages stand in for it without a notice. */
  readonly connecting: boolean;
  /** Opens the conversation again after an error. */
  readonly retry: () => void;
  /** Types a message into the terminal (paste plus Enter) while its Chat shows. */
  readonly send: (text: string) => Promise<"sent" | ConversationSendFailure>;
  /** Stops the agent's turn with its own stop key while its Chat shows (SIGO-511). */
  readonly stop: () => Promise<"stopped" | ConversationStopFailure>;
  /** Answers a question the agent asked without stopping for it, in message `entry` (decision 0131). */
  readonly answer: (
    entry: string,
    keys: readonly string[],
  ) => Promise<"sent" | ConversationAnswerFailure>;
  /**
   * The agent puts a message stopped before its answer back into its input: Claude Code does (checked on 2.1.345),
   * Codex keeps it (0.177), and a Chat bridge has no input of its own (decision 0119 §8).
   */
  readonly handsBack: boolean;
  /** Saves an image pasted into the composer next to the terminal; resolves with its quoted path. */
  readonly uploadImage: ChatImageUpload;
  /** The agent's slash commands for the composer's `/` menu. */
  readonly commands: () => Promise<readonly ConversationCommand[]>;
  /**
   * Reads the message the agent suggests sending next off its own input; only Claude Code drafts one (checked on
   * 2.1.346; Codex 0.177 and Antigravity 1.5.29 have none, decision 0127).
   */
  readonly suggestion?: (() => Promise<string | undefined>) | undefined;
  /** Switches one of the agent's settings (a Chat bridge, decision 0109). */
  readonly setConfig: (
    configId: string,
    value: string,
  ) => Promise<"set" | ConversationConfigFailure>;
  /** Asks for the page of messages before the earliest one shown. */
  readonly loadOlder: () => void;
  /**
   * The plan whose task board the user folded, kept with the pane so it lasts while the pane shows the terminal; a new
   * plan opens again (decision 0117).
   */
  readonly tasksFolded: string | undefined;
  readonly setTasksFolded: (plan: string | undefined) => void;
}

export type ChatImageUpload = (
  image: { readonly type: TerminalImageType; readonly bytes: Uint8Array },
  signal: AbortSignal,
) => Promise<{ readonly path: string } | ConversationImageFailure>;

/**
 * Why a terminal has no Chat source, or undefined when it has one (ADR-0012): Claude Code always; Codex and
 * Antigravity only when Sigo launched them with the Chat hook or the Chat bridge. Compares the raw `status.app`, not
 * the display label.
 */
export function missingChatSource(
  app: string | null | undefined,
  chatHook: boolean,
): ConversationUnavailableReason | undefined {
  if (app === CLAUDE_CODE_APP) return undefined;
  if (app === CODEX_APP || app === AGY_BRIDGE_APP)
    return chatHook ? undefined : "not_launched_by_sigo";
  if (app === ANTIGRAVITY_APP) return "not_launched_by_sigo";
  return app ? "unsupported_agent" : "not_agent_terminal";
}

/** The pane and the device use the same numeric view preference. */
export const PANE_VIEW_STORED: Readonly<Record<PaneCardView, number>> = { chat: 1, terminal: 2 };

const lastView = createPersistedStore({
  key: { name: "sigo:new-terminal:last-view", medium: "localStorage", retention: "device" },
  schema: z.literal([0, PANE_VIEW_STORED.chat, PANE_VIEW_STORED.terminal]),
  storage: localPreferenceStorage,
  defaultValue: 0,
  register: true,
});

/**
 * Before the first choice, Chat bridges open in Chat and other agents in Terminal. Chat needs a Chat source.
 */
export function shownView(
  stored: number,
  app: string | null | undefined,
  available: boolean,
): PaneCardView {
  if (!available) return "terminal";
  if (stored === PANE_VIEW_STORED.chat) return "chat";
  if (stored === PANE_VIEW_STORED.terminal) return "terminal";
  return app === AGY_BRIDGE_APP ? "chat" : "terminal";
}

/**
 * A pane's Chat view (ADR-0012): which view shows, whether Chat can be chosen, and the conversation. The
 * conversation is subscribed only while Chat is showing, so Host daemon tails transcripts for visible panes only.
 * Each pane samples the last explicit choice on this device at mount unless it has its own saved view.
 */
export function usePaneChat(
  client: EnvironmentClient,
  reference: TerminalReference,
  live: boolean,
  app: string | null | undefined,
  /** Sigo launched this agent with the Chat hook or the Chat bridge (the directory's `chatHook`). */
  chatHook: boolean,
  viewKey?: string,
): PaneChat {
  const [stored, setStored] = useState(() => readViewportPreference(viewKey, lastView.getState()));
  const [tasksFolded, setTasksFolded] = useState<string>();
  const showView = (view: PaneCardView) => {
    setStored(PANE_VIEW_STORED[view]);
    saveViewportPreference(viewKey, PANE_VIEW_STORED[view]);
  };
  const missing = missingChatSource(app, chatHook);
  const canFollow = live && missing === undefined;
  const desktop = Boolean(readDesktopBridge());
  const lease =
    client.access ?? (desktop ? desktopOfflineLease(reference.environmentId) : undefined);
  const topic = "conversation:" + JSON.stringify([reference.coreId, reference.address]);
  const cache = useMemo(() => webOfflineSnapshot(lease, topic, 128 * 1024), [lease, topic]);
  const chosen = shownView(stored, app, canFollow || desktop) === "chat";
  // The registry caches one client per Environment, so this lookup is idempotent.
  const conversations = chosen && canFollow ? getConversationsClient(client) : undefined;
  const conversation = useConversation(conversations, reference, cache, desktop);
  const cached = useOfflineConversation(conversation, cache, lease?.signal);
  const offlineEntries = desktop && cached?.length ? cached : undefined;
  const available = canFollow || offlineEntries !== undefined;
  const shown = chosen && available;
  return {
    view: shown ? "chat" : "terminal",
    available,
    reason: chatUnavailableCopy(missing ?? "unsupported_agent"),
    setView(view) {
      showView(view);
      if (!available) return;
      try {
        lastView.setState(PANE_VIEW_STORED[view]);
      } catch {
        // The pane can still switch when storage is unavailable.
      }
    },
    openTerminal: () => showView("terminal"),
    conversation,
    offlineEntries,
    // Without a client the state is `loading` too, but nothing connects: Chat cannot follow the terminal now.
    connecting: conversations !== undefined && conversation.status === "loading",
    retry: () => conversations?.retry(reference),
    send: (text) => conversations?.send(reference, text) ?? Promise.resolve("not_open"),
    stop: () => conversations?.stop(reference) ?? Promise.resolve("not_open"),
    answer: (entry, keys) =>
      conversations?.answer(reference, entry, keys) ?? Promise.resolve("not_open"),
    handsBack: app === CLAUDE_CODE_APP,
    uploadImage: (image, signal) =>
      conversations?.uploadImage(reference, image, signal) ?? Promise.resolve("not_open"),
    commands: () => conversations?.commands(reference) ?? Promise.resolve([]),
    suggestion:
      app === CLAUDE_CODE_APP
        ? () => conversations?.suggestion(reference) ?? Promise.resolve(undefined)
        : undefined,
    setConfig: (configId, value) =>
      conversations?.setConfig(reference, configId, value) ?? Promise.resolve("not_open"),
    loadOlder: () => conversations?.loadOlder(reference),
    tasksFolded,
    setTasksFolded,
  };
}
