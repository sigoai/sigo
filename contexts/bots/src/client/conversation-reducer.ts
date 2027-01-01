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

/** Adds items to their own conversation. One that is there already gives way only to a later copy. */
export function addBotConversationItems(
  state: BotConversationsState,
  conversationId: string,
  items: readonly BotConversationItem[],
): BotConversationsState {
  const current = botConversationContent(state, conversationId);
  const added = items.filter(
    (item) =>
      item.conversationId === conversationId &&
      !current.items.some(
        (existing) =>
          (existing.seq === item.seq || existing.id === item.id) && !isNewerItem(item, existing),
      ),
  );
  if (!added.length) return state;
  return withContent(state, conversationId, {
    ...current,
    items: [
      ...current.items.filter(({ id }) => !added.some((item) => item.id === id)),
      ...added,
    ].sort((a, b) => a.seq - b.seq),
  });
}

/** Says what waits in one conversation now. */
export function withMessageWaits(
  state: BotConversationsState,
  conversationId: string,
  waits: readonly BotMessageWait[],
): BotConversationsState {
  return withContent(state, conversationId, {
    ...botConversationContent(state, conversationId),
    waits,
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
      const existingIndex = current.items.findIndex(
        (existing) => existing.seq === event.item.seq || existing.id === event.item.id,
      );
      if (existingIndex >= 0) {
        if (JSON.stringify(current.items[existingIndex]) === JSON.stringify(event.item)) {
          return state;
        }
        return withContent(state, event.conversationId, {
          ...current,
          items: current.items.map((item, idx) => (idx === existingIndex ? event.item : item)),
        });
      }
      return withContent(state, event.conversationId, {
        ...current,
        items: [...current.items, event.item].sort((a, b) => a.seq - b.seq),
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
          return withContent(state, event.conversationId, {
            ...current,
            activeTurn: { ...turn, parts: upsertById(turn.parts, { ...part, text }) },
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
