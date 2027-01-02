import {
  GONE_MESSAGE_NOTICE,
  readBotPlaceLink,
  type BotConversationItem,
  type BotPlace,
} from "@sigo/bots/contract";
import type { RoutineHit } from "@sigo/routines/contract";
import { useState } from "react";

import { toast } from "../../ui/index.ts";
import type { BotHomeView } from "./bot-home-view.ts";
import type { BotPageProps } from "./bot-page-state.ts";
import type { useBotPageConversation } from "./use-bot-page-conversation.ts";

/** The message that a link leads to, once its conversation is read far enough to say whether it is there. */
export interface LinkedMessage {
  readonly seq: number;
  readonly found: boolean;
  /** It was brought into view, or its owner has to hear that it is gone. */
  readonly onShown: () => void;
}

/** Answers for a conversation with what of it is read. `settled`: nothing is missing in `items`. */
export type FindLinkedMessage = (
  items: readonly BotConversationItem[],
  settled: boolean,
) => LinkedMessage | undefined;

const ofRoutine = ({ routineId, turnId }: RoutineHit) => `routine:${routineId}:${turnId}`;

/** The links to one message: the one in the address of the page, and those in what the Bot wrote about this Bot. */
export function useBotPageLinks(
  { environmentId, botId, request, decision: shownDecision, address }: BotPageProps,
  standing: Pick<
    ReturnType<typeof useBotPageConversation>,
    "conversations" | "routine" | "setRoutine" | "show"
  >,
  showHome: (view: BotHomeView) => void,
  tasks: readonly { readonly id: string }[] | undefined,
) {
  /** The conversation that the address names. A card is in one, and names none. */
  function addressed(): BotPlace {
    if (request?.task) return { task: request.task };
    if (shownDecision?.startsWith("routine:")) return { decision: shownDecision };
    return address?.id === undefined ? {} : { conversation: address.id };
  }
  const [target, setTarget] = useState<BotPlace>();
  const asked = request?.message;
  const [taken, setTaken] = useState<number>();
  if (asked !== taken) {
    setTaken(asked);
    if (asked !== undefined) setTarget({ ...addressed(), message: asked });
  }

  function find(here: Omit<BotPlace, "message">): FindLinkedMessage | undefined {
    const seq = target?.message;
    if (
      seq === undefined ||
      target?.task !== here.task ||
      target?.decision !== here.decision ||
      target?.conversation !== here.conversation
    )
      return undefined;
    return (items, settled) => {
      const found = items.some((item) => item.seq === seq);
      if (!found && !settled) return undefined;
      return {
        seq,
        found,
        onShown() {
          setTarget(undefined);
          if (!found) toast(GONE_MESSAGE_NOTICE);
        },
      };
    };
  }

  /** Goes to a place of this Bot without leaving the page. Answers false for every other link. */
  function open(href: string): boolean {
    const link = readBotPlaceLink(href);
    if (link?.ref.environmentId !== environmentId || link.ref.botId !== botId) return false;
    const { task, decision, conversation } = link.place;
    if (task !== undefined) {
      if (!tasks?.some(({ id }) => id === task)) return false;
      showHome({ page: "task", taskId: task });
    } else if (decision !== undefined) {
      const routine = standing.conversations.find(({ hit }) => ofRoutine(hit) === decision);
      if (!routine) return false;
      standing.setRoutine(routine);
    } else standing.show(conversation);
    setTarget(link.place);
    return true;
  }

  return {
    open,
    inRoutine: standing.routine && find({ decision: ofRoutine(standing.routine.hit) }),
    /** In Main, or in the Side conversation `id`. */
    in: (id: string | undefined) => find(id === undefined ? {} : { conversation: id }),
    inTask: (task: string) => find({ task }),
  };
}
