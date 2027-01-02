// The pages of a Bot's conversations on the navigation stack (design rule T24): the list above the Main conversation,
// and each Side conversation above the list, or above whatever was there when a notification was pressed.
import type { BotPlace } from "@sigo/bots/contract";

import type { SelectedBotRef } from "./bots/bots-list-screen.tsx";
import {
  allocateDetailKey,
  botEntry,
  sameBotRef,
  topMobileDetail,
  type MobileBotConversationDetail,
  type MobileBotDetail,
  type MobileNavigationState,
  type OpenBotConversationInput,
} from "./mobile-navigation.ts";

/** The list of the Bot whose page is on top. */
export function openBotConversations(state: MobileNavigationState): MobileNavigationState {
  const bot = topMobileDetail(state);
  if (bot?.kind !== "bot") return state;
  const { environmentId, botId } = bot.ref;
  return {
    ...state,
    stack: [
      ...state.stack,
      {
        kind: "bot-conversations",
        key: allocateDetailKey("bot-conversations", `${environmentId}:${botId}`),
        // The Outside conversation that Main was opened at is no part of this page.
        ref: { environmentId, botId },
      },
    ],
  };
}

function botConversationEntry(
  key: string | undefined,
  { ref, conversation, decision, name, link }: OpenBotConversationInput,
): MobileBotConversationDetail {
  const { environmentId, botId } = ref;
  return {
    kind: "bot-conversation",
    key: key ?? allocateDetailKey("bot-conversation", `${environmentId}:${botId}`),
    ref: { environmentId, botId },
    conversation,
    ...(name !== undefined && { name }),
    ...(decision !== undefined && { decision }),
    ...(link !== undefined && { link }),
  };
}

/** The place in the conversations of a Bot that a link names, over the Main conversation of that Bot. */
export function openBotPlace(
  state: MobileNavigationState,
  { ref, place: link }: { readonly ref: SelectedBotRef; readonly place: BotPlace },
): MobileNavigationState {
  const open = state.stack.find(
    (entry): entry is MobileBotDetail => entry.kind === "bot" && sameBotRef(entry.ref, ref),
  );
  const { conversation, decision } = link;
  if (conversation === undefined)
    return { tab: "bots", stack: [botEntry(open, { ref, decision, link })] };
  return openBotConversation(
    { tab: "bots", stack: [botEntry(open, { ref })] },
    { ref, conversation, decision, link },
  );
}

/**
 * A Side conversation over the page that the person is on, such as the list, or whatever was there
 * when a notification was pressed. Back leads there again.
 */
export function openBotConversation(
  state: MobileNavigationState,
  input: OpenBotConversationInput,
): MobileNavigationState {
  const there = state.stack.findIndex(
    (entry) =>
      entry.kind === "bot-conversation" &&
      entry.conversation === input.conversation &&
      sameBotRef(entry.ref, input.ref),
  );
  if (there === -1) {
    return { ...state, stack: [...state.stack, botConversationEntry(undefined, input)] };
  }
  const entry = botConversationEntry(state.stack[there]?.key, input);
  return { ...state, stack: [...state.stack.slice(0, there), entry] };
}

/** The first message was sent, and `New conversation` is the conversation with this ID from now on. */
export function nameBotConversation(
  state: MobileNavigationState,
  key: string,
  conversation: string,
): MobileNavigationState {
  return {
    ...state,
    stack: state.stack.map((entry) =>
      entry.key === key && entry.kind === "bot-conversation" ? { ...entry, conversation } : entry,
    ),
  };
}

/** A link to a decision opened the Bot, and the card is in this Side conversation: its page takes that place. */
export function moveBotToConversation(
  state: MobileNavigationState,
  key: string,
  conversation: string,
): MobileNavigationState {
  return {
    ...state,
    stack: state.stack.map((entry) =>
      entry.key === key && entry.kind === "bot"
        ? botConversationEntry(undefined, { ...entry, conversation })
        : entry,
    ),
  };
}

/** The Bot has no such conversation: its Main conversation says so, the one below this page or a new one. */
export function leaveGoneBotConversation(
  state: MobileNavigationState,
  key: string,
): MobileNavigationState {
  const index = state.stack.findIndex((entry) => entry.key === key);
  const gone = state.stack[index];
  if (gone?.kind !== "bot-conversation") return state;
  const main = state.stack.findLastIndex(
    (entry, at) => at < index && entry.kind === "bot" && sameBotRef(entry.ref, gone.ref),
  );
  const below = state.stack[main];
  const bot = botEntry(below?.kind === "bot" ? below : undefined, {
    ref: gone.ref,
    name: gone.name,
  });
  return {
    ...state,
    stack: [
      ...state.stack.slice(0, main === -1 ? index : main),
      { ...bot, conversationGone: true },
    ],
  };
}

/**
 * A Task is told in the Main conversation of its Bot. The one below this page is on top again, or a
 * new one stands above it, from which Back leads here.
 */
export function showLocalTask(
  state: MobileNavigationState,
  key: string,
  taskId: string,
): MobileNavigationState {
  const index = state.stack.findIndex((entry) => entry.key === key);
  const from = state.stack[index];
  if (from?.kind !== "bot-conversation") return state;
  const main = state.stack.findLastIndex(
    (entry, at) => at < index && entry.kind === "bot" && sameBotRef(entry.ref, from.ref),
  );
  const below = state.stack[main];
  const bot = botEntry(below?.kind === "bot" ? below : undefined, {
    ref: below?.kind === "bot" ? below.ref : from.ref,
    name: from.name,
  });
  return {
    ...state,
    stack: [
      ...state.stack.slice(0, main === -1 ? index + 1 : main),
      { ...bot, task: { id: taskId } },
    ],
  };
}
