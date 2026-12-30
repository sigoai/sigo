import { useState } from "react";

import type {
  BotConversationContent,
  BotConversationState,
  BotConversationStore,
} from "../client.ts";
import {
  mainConversationSummary,
  openBotConversation,
  type BotConversationSummary,
  type BotDecisionCardView,
  type OpenBotConversation,
} from "../contract.ts";
import type { BotActionTarget } from "./bot-actions.ts";
import { waitingAsks } from "./bot-asks.ts";
import type { LocalTaskCard } from "./local-task-cards.ts";
import { useBotConversationActivity } from "./use-bot-conversation-activity.ts";
import {
  useOwnerConversation,
  type OwnerConversation,
  type OwnerConversationPlace,
} from "./use-owner-conversation.ts";

export interface OpenConversation {
  /** Undefined until the Bot is here, which names its Main conversation. */
  readonly open: OpenBotConversation | undefined;
  readonly owner: OwnerConversation;
  /** Main and the Side conversations, also before the stream lists them. */
  readonly list: readonly BotConversationSummary[];
  /** The conversations in which the Bot answers now. */
  readonly working: readonly string[];
}

/**
 * The conversation of a Bot with its owner that an address or a page names: Main when it names
 * none, a Side conversation, or `new` for one that nothing was sent in yet.
 */
export function useOpenConversation(
  target: BotActionTarget,
  botId: string,
  {
    conversation,
    view,
    read,
    online: streaming,
  }: Pick<BotConversationState, "view" | "read" | "online"> & {
    readonly conversation: BotConversationStore;
  },
  requested: string | undefined,
  {
    online,
    reading,
    newOperationId,
    newUuid,
    onOpened,
  }: {
    readonly online: boolean;
    /** Whether the owner looks at the conversation now. */
    readonly reading: boolean;
    readonly newOperationId: () => string;
    readonly newUuid: () => string;
    /** The first message of a new conversation arrived, and the conversation has this ID. */
    readonly onOpened: (conversationId: string) => void;
  },
): OpenConversation {
  const { bot, conversationList } = view;
  const mainId = bot?.ownerConversationId;
  const { working, held } = useBotConversationActivity(conversation, requested);
  let open = mainId
    ? openBotConversation(requested, { mainId, list: conversationList, held })
    : undefined;
  // A list from before may lack a conversation that was begun since. Until the stream answers, only
  // a computer that is known to be away says that there is none.
  if (open?.kind === "gone" && !streaming && !target.avoidWake)
    open = { kind: "unknown", id: open.id };
  const [newId, setNewId] = useState(() => `side_${newUuid()}`);

  let place: OwnerConversationPlace = { id: mainId, source: "bot" };
  if (open?.kind === "side") place = { id: open.id, source: "own" };
  else if (open?.kind === "new") place = { id: newId, source: "new" };
  // What this device keeps of the conversation, for when the computer is away.
  const kept =
    open?.kind === "side" && read?.source === "snapshot"
      ? read.snapshot.sideConversations.find(({ id }) => id === place.id)
      : undefined;
  const saved: BotConversationContent | undefined = kept && { items: kept.items, activeTurn: null };
  const owner = useOwnerConversation(target, botId, conversation, place, {
    online,
    newOperationId,
    reading: reading && (open?.kind === "main" || open?.kind === "side"),
    main: read?.main,
    saved,
    onOpened(id) {
      setNewId(`side_${newUuid()}`);
      onOpened(id);
    },
  });
  return {
    open,
    owner,
    list: conversationList.length || !bot ? conversationList : [mainConversationSummary(bot)],
    working,
  };
}

/** The conversations of the list in which something waits for the owner. */
export function waitingConversations(
  { list, working }: Pick<OpenConversation, "list" | "working">,
  cardsOf: (conversationId: string) => readonly BotDecisionCardView[],
  /** What the Local Tasks of the Bot ask. They ask in its Main conversation. */
  taskCards: readonly LocalTaskCard[],
): ReadonlySet<string> {
  return new Set(
    list
      .filter(
        ({ id, scope }) =>
          waitingAsks(cardsOf(id), scope === "main" ? taskCards : [], {
            answering: working.includes(id),
          }).length > 0,
      )
      .map(({ id }) => id),
  );
}
