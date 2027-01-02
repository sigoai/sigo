import { useEffect, useEffectEvent, useRef, useState } from "react";

import type {
  BotConversationContent,
  BotConversationState,
  BotConversationStore,
} from "../client.ts";
import {
  NEW_BOT_CONVERSATION,
  cardsOfConversation,
  conversationOfCard,
  conversationOfTask,
  mainConversationSummary,
  openBotConversation,
  type BotConversationSummary,
  type MessageWait,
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
  /**
   * Undefined until the Bot is here, which names its Main conversation. While it is `unknown`,
   * nothing is shown of another conversation and nothing can be sent.
   */
  readonly open: OpenBotConversation | undefined;
  readonly owner: OwnerConversation;
  /** Main and the Side conversations, also before the stream lists them. */
  readonly list: readonly BotConversationSummary[];
  /** The conversations in which the Bot answers now. */
  readonly working: readonly string[];
  /**
   * The conversations whose unsent words stay. Undefined until the stream answers: a list from
   * before may lack a conversation, and nothing is forgotten on a guess.
   */
  readonly kept: readonly string[] | undefined;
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
    waitsFor,
    reading,
    newOperationId,
    newUuid,
    moveDraft,
    giveBack,
    onOpened,
  }: {
    readonly online: boolean;
    /** What keeps a message on this device while the computer is not online. */
    readonly waitsFor?: MessageWait | undefined;
    /** Whether the owner looks at the conversation now. */
    readonly reading: boolean;
    readonly newOperationId: () => string;
    readonly newUuid: () => string;
    /** What was typed since the first message left belongs to the conversation that it opened. */
    readonly moveDraft: (from: string, to: string) => void;
    /** Another device deleted a conversation that these words never reached. They belong in the field of Main. */
    readonly giveBack: (words: string) => void;
    /** The new conversation has this ID now. Not called when the owner went elsewhere meanwhile. */
    readonly onOpened: (conversationId: string) => void;
  },
): OpenConversation {
  const { bot, conversationList } = view;
  const mainId = bot?.ownerConversationId;
  const { working, held } = useBotConversationActivity(conversation, requested);
  let open = openBotConversation(requested, { mainId, list: conversationList, held });
  // A list from before may lack a conversation that was begun since. Until the stream answers, only
  // a computer that is known to be away says that there is none.
  if (open?.kind === "gone" && !streaming && !target.avoidWake)
    open = { kind: "unknown", id: open.id };
  // A first message that did not go stands on the page of the new conversation again.
  const [newId, setNewId] = useState(
    () =>
      target
        .outgoing(botId)
        .store.getState()
        .messages.find(({ opensConversation }) => opensConversation)?.conversationId ??
      `side_${newUuid()}`,
  );

  // An answer can come after the owner went to another conversation, or left the page.
  const stands = useRef<string>(undefined);
  useEffect(() => {
    stands.current = requested;
    return () => {
      stands.current = undefined;
    };
  }, [requested]);

  let place: OwnerConversationPlace = { id: undefined, source: "own" };
  if (!open || open.kind === "main") place = { id: mainId, source: "bot" };
  else if (open.kind === "side") place = { id: open.id, source: "own" };
  else if (open.kind === "new") place = { id: newId, source: "new" };
  // What this device keeps of the conversation, for when the computer is away.
  const savedSide =
    open?.kind === "side" && read?.source === "snapshot"
      ? read.snapshot.sideConversations.find(({ id }) => id === place.id)
      : undefined;
  const saved: BotConversationContent | undefined = savedSide && {
    items: savedSide.items,
    activeTurn: null,
  };
  const owner = useOwnerConversation(target, botId, conversation, place, {
    online,
    waitsFor,
    newOperationId,
    reading: reading && (open?.kind === "main" || open?.kind === "side"),
    main: read?.main,
    saved,
    onOpened(id) {
      setNewId(`side_${newUuid()}`);
      moveDraft(NEW_BOT_CONVERSATION, id);
      if (stands.current === NEW_BOT_CONVERSATION) onOpened(id);
    },
  });
  const kept =
    streaming && conversationList.length
      ? [...conversationList.map(({ id }) => id), ...(requested === undefined ? [] : [requested])]
      : undefined;
  useForgetOutgoing(target, botId, kept, giveBack);
  return {
    open,
    owner,
    list: conversationList.length || !bot ? conversationList : [mainConversationSummary(bot)],
    working,
    kept,
  };
}

/** What never reached a Side conversation that was deleted goes back to its owner, who may still want to say it. */
function useForgetOutgoing(
  target: BotActionTarget,
  botId: string,
  kept: readonly string[] | undefined,
  giveBack: (words: string) => void,
): void {
  const ids = kept?.join("\n");
  const forget = useEffectEvent((there: ReadonlySet<string>) => {
    const outgoing = target.outgoing(botId);
    const lost = outgoing.store.getState().messages.filter(
      ({ conversationId, opensConversation }) =>
        // The conversation of a Task or of a Routine is in no list.
        conversationId.startsWith("side_") && !opensConversation && !there.has(conversationId),
    );
    for (const { operationId } of lost) outgoing.remove(operationId);
    const words = lost.flatMap(({ text, progress }) =>
      text && progress.state !== "canceled" ? [text] : [],
    );
    if (words.length > 0) giveBack(words.join("\n"));
  });
  useEffect(() => {
    if (ids !== undefined) forget(new Set(ids.split("\n")));
  }, [ids]);
}

/** Leaves a conversation that the Bot does not have, or no longer has. */
export function useLeaveGoneConversation(
  open: OpenBotConversation | undefined,
  /** The conversation that this page deleted, so the owner needs no word that it is gone. */
  deleted: string | undefined,
  leave: (byOwner: boolean) => void,
): void {
  const gone = open?.kind === "gone" ? open.id : undefined;
  const byOwner = gone === deleted;
  const onGone = useEffectEvent(leave);
  useEffect(() => {
    if (gone !== undefined) onGone(byOwner);
  }, [gone, byOwner]);
}

type CardsView = Parameters<typeof cardsOfConversation>[1];

/** The conversations of the list in which something waits for the owner. */
export function waitingConversations(
  { list, working }: Pick<OpenConversation, "list" | "working">,
  view: CardsView,
  /** What the Local Tasks of the Bot ask, each where the owner asked for it. */
  taskCards: readonly LocalTaskCard[],
): ReadonlySet<string> {
  return new Set(
    list
      .filter(
        ({ id }) =>
          waitingAsks(
            cardsOfConversation(id, view),
            taskCards.filter(({ task }) => conversationOfTask(task, view) === id),
            { answering: working.includes(id) },
          ).length > 0,
      )
      .map(({ id }) => id),
  );
}

/** The conversation in which something waits longest for the owner: Main when nothing does. */
export function longestWaitingConversation(
  view: CardsView,
  /** What the Local Tasks of the Bot ask, each where the owner asked for it. */
  taskCards: readonly LocalTaskCard[],
): string | undefined {
  const [first] = waitingAsks(view.decisionCards, taskCards, { answering: false });
  return (
    (first?.from === "bot"
      ? conversationOfCard(first.card, view)
      : first && conversationOfTask(first.card.task, view)) ?? view.bot?.ownerConversationId
  );
}
