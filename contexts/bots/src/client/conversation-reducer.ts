import type {
  ActiveBotTurn,
  BotConversationItem,
  BotDecisionCardView,
  BotDocument,
  BotModelReadiness,
  BotStreamEvent,
  BotSummary,
  GetBotResponse,
  BotMessageWait,
} from "../contract.ts";
import {
  upsertBotConversation,
  type BotConversationSummary,
} from "../contract/conversation-list-schemas.ts";

/** What a client holds of one Bot conversation: its items in order and the turn that runs in it. */
export interface BotConversationContent {
  readonly items: readonly BotConversationItem[];
  readonly activeTurn: ActiveBotTurn | null;
  /** What waits for a model or for the owner. Absent while this client does not know. */
  readonly waits?: readonly BotMessageWait[] | undefined;
}

/** Whether `next` is a later copy of an item: its owner changed it, or took it back, in between. */
export function isNewerItem(next: BotConversationItem, known: BotConversationItem): boolean {
  return changedAt(next) > changedAt(known);
}

const changedAt = (item: BotConversationItem) =>
  ("changedAt" in item ? item.changedAt : undefined) ?? 0;

interface BotState {
  readonly bot: BotSummary | undefined;
  readonly routineConversations?: GetBotResponse["routineConversations"];
  readonly outsideConversations: GetBotResponse["outsideConversations"];
  /**
   * Main and the Side conversations in the order of the list, each with its own unread. Empty
   * until a stream snapshot or `listBotConversations` brought them.
   */
  readonly conversationList: readonly BotConversationSummary[];
  readonly documents: readonly BotDocument[];
  readonly decisionCards: readonly BotDecisionCardView[];
  /** The Bot's Model readiness; absent until Host daemon reports it. */
  readonly modelReadiness?: BotModelReadiness | undefined;
  readonly deleted: boolean;
}

/**
 * Pure reducer state for a Bot subscribed to `BotsService/StreamBots`: the Bot, and the content of
 * each of its conversations under the ID of that conversation.
 */
export interface BotConversationsState extends BotState {
  readonly conversations: Readonly<Record<string, BotConversationContent>>;
}

/** One conversation as a page shows it: the Bot together with the content of that conversation. */
export interface BotConversationViewState extends BotState, BotConversationContent {}

const NO_CONTENT: BotConversationContent = { items: [], activeTurn: null };

/** The content of one conversation. One that the state does not hold is empty. */
export function botConversationContent(
  state: Pick<BotConversationsState, "conversations">,
  conversationId: string | undefined,
): BotConversationContent {
  return (conversationId !== undefined && state.conversations[conversationId]) || NO_CONTENT;
}

/** The conversation in which the turn runs, while it does. */
export function botTurnConversation(
  state: Pick<BotConversationsState, "conversations">,
  turnId: string,
): BotConversationContent | undefined {
  return Object.values(state.conversations).find(({ activeTurn }) => activeTurn?.turnId === turnId);
}

function withContent(
  state: BotConversationsState,
  conversationId: string,
  content: BotConversationContent,
): BotConversationsState {
  return { ...state, conversations: { ...state.conversations, [conversationId]: content } };
}

/**
 * A conversation that its owner deleted: it leaves the list, and its messages, the turn that ran in
 * it and its cards go with it. `bot` no longer counts them.
 */
export function withoutBotConversation(
  state: BotConversationsState,
  conversationId: string,
  bot: BotSummary,
): BotConversationsState {
  const { [conversationId]: _gone, ...conversations } = state.conversations;
  return {
    ...state,
    bot,
    conversationList: state.conversationList.filter(({ id }) => id !== conversationId),
    conversations,
    decisionCards: state.decisionCards.filter((card) => card.conversationId !== conversationId),
  };
}

/** Puts an item in its place. One that is there already under its ID is replaced, and can move. */
function putItem(
  items: readonly BotConversationItem[],
  next: BotConversationItem,
): readonly BotConversationItem[] {
  return [...items.filter(({ id, seq }) => id !== next.id && seq !== next.seq), next].sort(
    (a, b) => a.seq - b.seq,
  );
}

const waits = (item: BotConversationItem): boolean =>
  item.kind === "user_message" && item.waits === true;
const joins = (item: BotConversationItem): boolean =>
  item.kind === "user_message" && item.joining === true;

/**
 * Adds items that were read to their own conversation. An item that the conversation already has gives way only to a
 * later copy: one that its owner changed, one that the turn that runs was given, one that has moved down, or a message
 * that no longer waits, whose turn and place are other ones now.
 */
export function addBotConversationItems(
  state: BotConversationsState,
  conversationId: string,
  items: readonly BotConversationItem[],
): BotConversationsState {
  const current = botConversationContent(state, conversationId);
  let next = current.items;
  for (const item of items) {
    if (item.conversationId !== conversationId) continue;
    const existing = next.find(({ id, seq }) => id === item.id || seq === item.seq);
    const isLater =
      !existing ||
      isNewerItem(item, existing) ||
      (item.id === existing.id && item.seq > existing.seq) ||
      (waits(existing) && !waits(item) && !isNewerItem(existing, item)) ||
      (joins(item) && !joins(existing) && waits(existing));
    if (isLater) next = putItem(next, item);
  }
  return next === current.items
    ? state
    : withContent(state, conversationId, { ...current, items: next });
}

/** Says what waits in one conversation now. */
export function withMessageWaits(
  state: BotConversationsState,
  conversationId: string,
  messageWaits: readonly BotMessageWait[],
): BotConversationsState {
  return withContent(state, conversationId, {
    ...botConversationContent(state, conversationId),
    waits: messageWaits,
  });
}

/** A deleted Bot keeps what its conversations hold, and no turn runs in any of them. */
export function markBotDeleted(state: BotConversationsState): BotConversationsState {
  const conversations: Record<string, BotConversationContent> = {};
  for (const [id, { items }] of Object.entries(state.conversations)) {
    conversations[id] = { items, activeTurn: null };
  }
  return { ...state, conversations, deleted: true };
}

export function initialBotConversationsState(initial?: GetBotResponse): BotConversationsState {
  if (!initial) {
    return {
      bot: undefined,
      outsideConversations: [],
      conversationList: [],
      documents: [],
      decisionCards: [],
      deleted: false,
      conversations: {},
    };
  }
  return {
    bot: initial.bot,
    ...(initial.routineConversations && { routineConversations: initial.routineConversations }),
    outsideConversations: initial.outsideConversations,
    conversationList: [],
    documents: initial.documents,
    decisionCards: initial.decisionCards,
    ...(initial.modelReadiness !== undefined && { modelReadiness: initial.modelReadiness }),
    deleted: false,
    conversations: {},
  };
}

function upsertById<T extends { readonly id: string }>(list: readonly T[], next: T): readonly T[] {
  const index = list.findIndex((item) => item.id === next.id);
  if (index >= 0) {
    return list.map((item, idx) => (idx === index ? next : item));
  }
  return [...list, next];
}

/**
 * Pure reducer applying an incoming `BotStreamEvent`. An event that names a conversation changes
 * that conversation only. Decisions belong to the Bot.
 */
export function applyBotConversationEvent(
  state: BotConversationsState,
  botId: string,
  event: BotStreamEvent,
): BotConversationsState {
  switch (event.kind) {
    case "snapshot": {
      const snapshot = event.conversation;
      if (snapshot && snapshot.bot.id === botId) {
        // Items are never removed, so those already here stay. A read brings the ones that this client
        // missed, the later copies, and what waits. The turns that run are exactly the ones the snapshot names.
        // A conversation that left the list was deleted while this client was away.
        const listed = new Set(snapshot.conversations.map(({ id }) => id));
        const deleted = new Set(
          state.conversationList.flatMap(({ id }) => (listed.has(id) ? [] : [id])),
        );
        const conversations: Record<string, BotConversationContent> = {};
        for (const [id, { items }] of Object.entries(state.conversations)) {
          if (items.length && !deleted.has(id)) conversations[id] = { items, activeTurn: null };
        }
        for (const turn of snapshot.activeTurns) {
          conversations[turn.conversationId] = {
            items: conversations[turn.conversationId]?.items ?? [],
            activeTurn: turn,
          };
        }
        return {
          ...initialBotConversationsState(snapshot),
          conversationList: snapshot.conversations,
          conversations,
        };
      }
      const matched = event.bots.find((item) => item.id === botId);
      if (!matched) return state;
      return { ...state, bot: matched };
    }
    case "bots_updated": {
      const matched = event.bots.find((item) => item.id === botId);
      if (!matched) return state;
      return { ...state, bot: matched };
    }
    case "conversation_item": {
      if (event.botId !== botId) return state;
      const current = botConversationContent(state, event.conversationId);
      const existing = current.items.find(({ id }) => id === event.item.id);
      if (existing && JSON.stringify(existing) === JSON.stringify(event.item)) return state;
      return withContent(state, event.conversationId, {
        ...current,
        items: putItem(current.items, event.item),
      });
    }
    case "conversation_updated": {
      if (event.botId !== botId) return state;
      return {
        ...state,
        conversationList: upsertBotConversation(state.conversationList, event.conversation),
      };
    }
    case "message_waits_updated": {
      if (event.botId !== botId) return state;
      return withMessageWaits(state, event.conversationId, event.waits);
    }
    case "conversation_deleted": {
      if (event.botId !== botId) return state;
      return withoutBotConversation(state, event.conversationId, event.bot);
    }
    case "part_started": {
      if (event.botId !== botId) return state;
      const current = botConversationContent(state, event.conversationId);
      const turn = current.activeTurn;
      const activeTurn =
        turn?.turnId === event.turnId
          ? { ...turn, parts: upsertById(turn.parts, event.part) }
          : {
              conversationId: event.conversationId,
              turnId: event.turnId,
              startedAt: event.startedAt,
              parts: [event.part],
            };
      return withContent(state, event.conversationId, { ...current, activeTurn });
    }
    case "part_delta":
    case "part_reset":
    case "part_completed": {
      if (event.botId !== botId) return state;
      const current = botConversationContent(state, event.conversationId);
      const turn = current.activeTurn;
      if (event.kind === "part_completed" && turn?.turnId === event.turnId) {
        return withContent(state, event.conversationId, {
          ...current,
          activeTurn: { ...turn, parts: upsertById(turn.parts, event.part) },
        });
      }
      if (event.kind !== "part_completed" && turn?.turnId === event.turnId) {
        const part = turn.parts.find(({ id }) => id === event.partId);
        if (
          part?.kind === "text" &&
          (event.kind === "part_reset" || event.offset === part.text.length)
        ) {
          const text = event.kind === "part_reset" ? "" : part.text + event.delta;
          // `Seen` goes with the next word.
          const parts = turn.parts.filter(({ kind }) => kind !== "seen");
          return withContent(state, event.conversationId, {
            ...current,
            activeTurn: { ...turn, parts: upsertById(parts, { ...part, text }) },
          });
        }
      }
      // The stream runner reconnects and receives an authoritative snapshot before more parts.
      throw new Error("Bot reply part does not match the active turn snapshot.");
    }
    case "turn_finished": {
      if (event.botId !== botId) return state;
      const current = botConversationContent(state, event.conversationId);
      if (current.activeTurn?.turnId !== event.turnId) return { ...state, bot: event.bot };
      return {
        ...withContent(state, event.conversationId, { ...current, activeTurn: null }),
        bot: event.bot,
      };
    }
    case "documents_updated": {
      if (event.botId !== botId) return state;
      return {
        ...state,
        bot: event.bot,
        documents: event.documents,
      };
    }
    case "decision_card_updated": {
      if (event.botId !== botId) return state;
      const previous = state.decisionCards.find(({ id }) => id === event.card.id);
      if (previous && previous.version > event.card.version) return state;
      return {
        ...state,
        bot: event.bot,
        decisionCards: upsertById(state.decisionCards, event.card),
      };
    }
    case "model_readiness_updated": {
      if (event.botId !== botId) return state;
      return { ...state, modelReadiness: event.modelReadiness };
    }
    case "bot_deleted": {
      if (event.botId !== botId) return state;
      return markBotDeleted(state);
    }
    case "heartbeat":
      return state;
  }
}
