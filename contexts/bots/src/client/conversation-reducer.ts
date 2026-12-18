import type {
  ActiveBotTurn,
  BotConversationItem,
  BotDecisionCardView,
  BotDelegatedAnswer,
  BotDeliveryProof,
  BotDocument,
  BotModelReadiness,
  BotStreamEvent,
  BotSummary,
  BotTask,
  GetBotResponse,
} from "../contract.ts";

/** Pure reducer state for a Bot conversation subscribed to `BotsService/StreamBots`. */
export interface BotConversationViewState {
  readonly bot: BotSummary | undefined;
  readonly items: readonly BotConversationItem[];
  readonly documents: readonly BotDocument[];
  readonly tasks: readonly BotTask[];
  readonly decisionCards: readonly BotDecisionCardView[];
  readonly delegatedAnswers: readonly BotDelegatedAnswer[];
  readonly proofs: readonly BotDeliveryProof[];
  readonly activeTurn: ActiveBotTurn | null;
  /** The Bot's Model readiness; absent until Host daemon reports it. */
  readonly modelReadiness?: BotModelReadiness | undefined;
  readonly deleted: boolean;
}

export function initialBotConversationViewState(
  initial?: GetBotResponse,
): BotConversationViewState {
  if (!initial) {
    return {
      bot: undefined,
      items: [],
      documents: [],
      tasks: [],
      decisionCards: [],
      delegatedAnswers: [],
      proofs: [],
      activeTurn: null,
      deleted: false,
    };
  }
  return {
    bot: initial.bot,
    items: initial.items,
    documents: initial.documents,
    tasks: initial.tasks,
    decisionCards: initial.decisionCards,
    delegatedAnswers: initial.delegatedAnswers,
    proofs: initial.proofs,
    activeTurn: initial.activeTurn,
    ...(initial.modelReadiness !== undefined && { modelReadiness: initial.modelReadiness }),
    deleted: false,
  };
}

function upsertById<T extends { readonly id: string }>(
  list: readonly T[],
  next: T,
  prepend = false,
): readonly T[] {
  const index = list.findIndex((item) => item.id === next.id);
  if (index >= 0) {
    return list.map((item, idx) => (idx === index ? next : item));
  }
  return prepend ? [next, ...list] : [...list, next];
}

/** Pure reducer applying an incoming `BotStreamEvent` to a Bot conversation view state. */
export function applyBotConversationEvent(
  state: BotConversationViewState,
  botId: string,
  event: BotStreamEvent,
): BotConversationViewState {
  switch (event.kind) {
    case "snapshot": {
      if (event.conversation && event.conversation.bot.id === botId) {
        return initialBotConversationViewState(event.conversation);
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
      const existingIndex = state.items.findIndex(
        (existing) => existing.seq === event.item.seq || existing.id === event.item.id,
      );
      if (existingIndex >= 0) {
        if (JSON.stringify(state.items[existingIndex]) === JSON.stringify(event.item)) return state;
        return {
          ...state,
          items: state.items.map((item, idx) => (idx === existingIndex ? event.item : item)),
        };
      }
      const nextItems = [...state.items, event.item].sort((a, b) => a.seq - b.seq);
      return {
        ...state,
        items: nextItems,
      };
    }
    case "part_started": {
      if (event.botId !== botId) return state;
      const current = state.activeTurn;
      const activeTurn =
        current?.turnId === event.turnId
          ? { ...current, parts: upsertById(current.parts, event.part) }
          : { turnId: event.turnId, startedAt: event.startedAt, parts: [event.part] };
      return { ...state, activeTurn };
    }
    case "part_delta":
    case "part_reset":
    case "part_completed": {
      if (event.botId !== botId) return state;
      const turn = state.activeTurn;
      if (event.kind === "part_completed" && turn?.turnId === event.turnId) {
        return { ...state, activeTurn: { ...turn, parts: upsertById(turn.parts, event.part) } };
      }
      if (event.kind !== "part_completed" && turn?.turnId === event.turnId) {
        const part = turn.parts.find(({ id }) => id === event.partId);
        if (
          part?.kind === "text" &&
          (event.kind === "part_reset" || event.offset === part.text.length)
        ) {
          const text = event.kind === "part_reset" ? "" : part.text + event.delta;
          return {
            ...state,
            activeTurn: { ...turn, parts: upsertById(turn.parts, { ...part, text }) },
          };
        }
      }
      // The stream runner reconnects and receives an authoritative snapshot before more parts.
      throw new Error("Bot reply part does not match the active turn snapshot.");
    }
    case "turn_finished": {
      if (event.botId !== botId) return state;
      return {
        ...state,
        bot: event.bot,
        activeTurn: state.activeTurn?.turnId === event.turnId ? null : state.activeTurn,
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
    case "task_updated": {
      if (event.botId !== botId) return state;
      return {
        ...state,
        bot: event.bot,
        tasks: upsertById(state.tasks, event.task, true),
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
    case "delegated_answer_updated": {
      if (event.botId !== botId) return state;
      const nextItems = event.updatedItem
        ? state.items.map((item) =>
            item.seq === event.updatedItem?.seq ? event.updatedItem : item,
          )
        : state.items;
      return {
        ...state,
        bot: event.bot,
        items: nextItems,
        delegatedAnswers: upsertById(state.delegatedAnswers, event.delegatedAnswer, true),
      };
    }
    case "proof_updated": {
      if (event.botId !== botId) return state;
      return {
        ...state,
        bot: event.bot,
        proofs: upsertById(state.proofs, event.proof, true),
      };
    }
    case "model_readiness_updated": {
      if (event.botId !== botId) return state;
      return { ...state, modelReadiness: event.modelReadiness };
    }
    case "bot_deleted": {
      if (event.botId !== botId) return state;
      return {
        ...state,
        activeTurn: null,
        deleted: true,
      };
    }
    case "heartbeat":
      return state;
  }
}
