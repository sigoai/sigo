import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useMemo } from "react";

import {
  conversationKey,
  type ConversationDisplayCache,
  type ConversationsClient,
  type ConversationState,
} from "../client.ts";

// React hook shared by Web, Desktop, and Mobile (ADR-0012, SIGO-490): zero JSX, zero DOM.

const IDLE: ConversationState = { status: "loading" };
const idleStore = {
  subscribe: () => () => undefined,
  getState: () => IDLE,
  getInitialState: () => IDLE,
};

type ConversationStore = {
  subscribe: (listener: () => void) => () => void;
  getState: () => ConversationState;
  getInitialState: () => ConversationState;
};

// A stable store per (client, terminal): a new object per render would unsubscribe and resubscribe,
// sending a close and an open frame every time.
const stores = new WeakMap<ConversationsClient, Map<string, ConversationStore>>();

function storeFor(client: ConversationsClient, reference: TerminalReference): ConversationStore {
  const key = conversationKey(reference);
  let byKey = stores.get(client);
  if (!byKey) {
    byKey = new Map();
    stores.set(client, byKey);
  }
  let store = byKey.get(key);
  if (!store) {
    const target = { ...reference };
    store = {
      subscribe: (listener) => client.watch(target, listener),
      getState: () => client.getState(target),
      getInitialState: () => IDLE,
    };
    byKey.set(key, store);
  }
  return store;
}

/**
 * Subscribes to a terminal's conversation while a client is given (pass one only while the Chat view is showing,
 * so the server only tails transcripts somebody looks at). Returns `loading` without a client.
 */
export function useConversation(
  client: ConversationsClient | undefined,
  reference: TerminalReference,
  cache?: ConversationDisplayCache,
  keepText = false,
): ConversationState {
  const { environmentId, coreId, terminalId } = reference;
  const store = useMemo(() => {
    if (!client) return idleStore;
    const target = { environmentId, coreId, terminalId };
    if (!cache) return storeFor(client, target);
    return {
      subscribe: (listener: () => void) =>
        client.watch(target, listener, {
          cache,
          mode: keepText ? "text" : "metadata",
        }),
      getState: () => client.getState(target),
      getInitialState: () => IDLE,
    };
  }, [cache, client, coreId, environmentId, keepText, terminalId]);
  return useStore(store, (state) => state);
}

export {
  chatBackgroundItems,
  chatBackgroundStatus,
  useChatBackground,
  type ChatBackgroundItem,
} from "./chat-background.ts";
export { mentionParts, sentImages } from "../display/chat-attachments.ts";
export { shortDuration, startsTurn, toChatEntries, workedFor } from "../display/chat-entries.ts";
export { undoMessage } from "../display/chat-changes.ts";
export { chatToolGroupSummary, splitLiveRun } from "../display/chat-groups.ts";
export { chatStep } from "../display/chat-step.ts";
export {
  chatAnswerKeys,
  chatAsked,
  chatPrompt,
  chatPromptKeys,
  permissionPromptCard,
  promptIdentity,
  type ChatPermission,
  type ChatPrompt,
  type ChatPromptOption,
  type ChatPromptQuestion,
  type PermissionPromptInput,
} from "../display/chat-permission.ts";
export type * from "../display/chat-view-types.ts";
export {
  CHAT_ANSWER_FAILURE_COPY,
  CHAT_DRAFT_GUARD_DESCRIPTION,
  CHAT_DRAFT_GUARD_OPEN_TERMINAL,
  CHAT_DRAFT_GUARD_REPLACE,
  CHAT_DRAFT_GUARD_TITLE,
  CHAT_IMAGE_FAILURE_COPY,
  CHAT_NEEDS_TERMINAL_COPY,
  CHAT_NEEDS_TERMINAL_TITLE,
  CHAT_SEND_FAILURE_COPY,
  CHAT_STOP_FAILURE_COPY,
  CHAT_CONFIG_FAILURE_COPY,
  CHAT_UNAVAILABLE_COPY,
  chatAgentName,
  chatViewStatus,
  type ChatViewStatus,
} from "./chat-status.ts";
export { SETTING_CONFIRM_MS, useAgentSettings } from "./use-agent-settings.ts";
export { SUGGESTION_READS_MS, useAgentSuggestion } from "./use-agent-suggestion.ts";
export {
  useDraftGuard,
  type DraftGuardSend,
  type DraftGuardState,
  type UseDraftGuardOptions,
} from "./use-draft-guard.ts";
export { useAgentWorking } from "./use-agent-working.ts";
export { useNeedsTerminalDetour } from "./use-needs-terminal-detour.ts";
export { useOfflineConversation } from "./use-offline-conversation.ts";
export { useQuestionSteps } from "./use-question-steps.ts";
