import type {
  ConversationSendOptions,
  ConversationSendOutcome,
  ConversationState,
} from "@sigo/conversations/client";
import {
  chatAgent,
  missingChatSource,
  type ConversationAnswerFailure,
  type ConversationCommand,
  type ConversationConfigFailure,
  type ConversationImageFailure,
  type ConversationStopFailure,
} from "@sigo/conversations/contract";
import {
  useAgentWorking,
  useConversation,
  useNeedsTerminalDetour,
} from "@sigo/conversations/headless";
import type { AgentState, TerminalImageType, TerminalReference } from "@sigo/terminals/contract";
import { useState } from "react";

import type { ChatDraftSlot } from "../../ui/index.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { SIGNED_OUT_PALETTE_ACCOUNT, type PaletteAccount } from "../preferences/palette-account.ts";
import { webSnapshotAccount } from "../security/access-scopes.ts";
import { CHECKING_NOTICE } from "./chat-notices.ts";
import { readChatView, recordChatView, type ChatViewChoice } from "./chat-view-choices.ts";
import { environmentChat } from "./environment-chat.ts";

/** The Inbox has not arrived, so nobody knows yet which agent runs in the terminal. */
export const UNREPORTED = Symbol("unreported");

export type TerminalViewKind = "terminal" | "chat";

export type ChatImageUpload = (
  image: { readonly type: TerminalImageType; readonly bytes: Uint8Array },
  signal: AbortSignal,
) => Promise<{ readonly path: string } | ConversationImageFailure>;

/** What Chat does through the terminal's agent. None of it takes control of the terminal. */
export interface ChatAgentActions {
  /**
   * Types a message into the terminal once. After a lost connection it settles from the transcript, and `unknown` when
   * that does not show the message; nothing sends it again.
   */
  readonly send: (
    text: string,
    options?: ConversationSendOptions,
  ) => Promise<ConversationSendOutcome>;
  /** Stops the agent's turn with its own stop key (SIGO-511). */
  readonly stop: () => Promise<"stopped" | ConversationStopFailure>;
  /** Answers a question the agent asked without stopping for it, in message `entry` (decision 0131). */
  readonly answer: (
    entry: string,
    keys: readonly string[],
  ) => Promise<"sent" | ConversationAnswerFailure>;
  /** The agent puts a message stopped before its answer back into its input (decision 0119 section 8). */
  readonly handsBack: boolean;
  /** Saves an image next to the terminal; resolves with its quoted path. */
  readonly uploadImage: ChatImageUpload;
  readonly commands: () => Promise<readonly ConversationCommand[]>;
  /** Reads the message the agent suggests sending next; absent for an agent that suggests none (decision 0127). */
  readonly suggestion?: (() => Promise<string | undefined>) | undefined;
  readonly setConfig: (
    configId: string,
    value: string,
  ) => Promise<"set" | ConversationConfigFailure>;
  readonly loadOlder: () => void;
}

export interface TerminalChat {
  /** Chat only while the user chose it and the terminal has a conversation to show. */
  readonly view: TerminalViewKind;
  /** The terminal runs an agent whose conversation Chat can follow. */
  readonly available: boolean;
  readonly setView: (view: TerminalViewKind) => void;
  readonly detailed: boolean;
  readonly setDetailed: (detailed: boolean) => void;
  /** To the terminal for a prompt Chat cannot show, and back to Chat by itself once that is done (SIGO-1035). */
  readonly detourToTerminal: () => void;
  readonly conversation: ConversationState;
  readonly retry: () => void;
  readonly agent: ChatAgentActions;
  readonly draftSlot: ChatDraftSlot;
}

/** Whose view choices apply: the account signed in to the connection's Service. */
function accountOf({ target }: EnvironmentClient): PaletteAccount {
  const origin = target.via === "relay" ? target.service.origin : "";
  return { origin, accountId: webSnapshotAccount(origin) ?? SIGNED_OUT_PALETTE_ACCOUNT };
}

/**
 * The Chat of one terminal (ADR-0086). Its conversation is followed only while Chat shows, so the Host daemon reads
 * transcripts for visible terminals only.
 */
export function useTerminalChat(
  client: EnvironmentClient,
  reference: TerminalReference,
  /** The agent of the terminal's Inbox entry; `UNREPORTED` until the Inbox has arrived. */
  app: string | null | typeof UNREPORTED,
  /** The agent's state in the Inbox. */
  agentState: AgentState | null | undefined,
): TerminalChat {
  const [account] = useState(() => accountOf(client));
  const [choice, setChoice] = useState(() => readChatView(account, reference));
  const { conversations, drafts } = environmentChat(client);
  useAgentWorking(conversations, reference, agentState);
  const available = app !== UNREPORTED && missingChatSource(app) === undefined;
  // After a reload the conversation opens without waiting for the Inbox to name the agent.
  const chosen = choice.chat && (available || app === UNREPORTED);
  const conversation = useConversation(chosen ? conversations : undefined, reference);
  const detour = useNeedsTerminalDetour(conversations, reference, chosen);
  const { environmentId, coreId, terminalId } = reference;
  const draftSlot = drafts.slot(JSON.stringify([environmentId, coreId, terminalId]));
  const known = app === UNREPORTED ? undefined : chatAgent(app);

  function choose(next: ChatViewChoice) {
    setChoice(next);
    recordChatView(account, reference, next);
  }

  return {
    view: chosen && !detour.active ? "chat" : "terminal",
    available,
    setView(view) {
      detour.clear();
      choose({ ...choice, chat: view === "chat" });
    },
    detailed: choice.detailed,
    setDetailed: (detailed) => choose({ ...choice, detailed }),
    detourToTerminal: detour.enter,
    conversation,
    retry: () => conversations.retry(reference),
    agent: {
      send: (text, options) =>
        conversations.send(reference, text, {
          ...options,
          onUnanswered: () => draftSlot.notify(CHECKING_NOTICE),
        }),
      stop: () => conversations.stop(reference),
      answer: (entry, keys) => conversations.answer(reference, entry, keys),
      handsBack: known?.handsBack === true,
      uploadImage: (image, signal) => conversations.uploadImage(reference, image, signal),
      commands: () => conversations.commands(reference),
      suggestion: known?.suggests ? () => conversations.suggestion(reference) : undefined,
      setConfig: (configId, value) => conversations.setConfig(reference, configId, value),
      loadOlder: () => conversations.loadOlder(reference),
    },
    draftSlot,
  };
}
