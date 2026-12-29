import { useEffect, useRef, useState } from "react";

import type { OpenRoutine } from "../routines/routine-detail.tsx";
import { useBotRoutines, useRoutineConversations } from "../routines/routines-api.ts";
import type { useBotConversation } from "./bots-api.ts";

/** Resolve a push from the Bot's own history before showing or marking either transcript. */
export function useBotPageConversation(
  environmentId: string,
  botId: string,
  decision: string | undefined,
  controller: ReturnType<typeof useBotConversation>,
) {
  const online = controller.readOnlySource === "live";
  const {
    view: { bot, decisionCards, outsideConversations },
    markRead: { mutate: mark },
    failure,
  } = controller;
  const routines = useBotRoutines(environmentId, botId, online);
  const { conversations, pending, retry } = useRoutineConversations(
    environmentId,
    botId,
    online,
    routines.data?.routines,
  );
  const [routine, setRoutine] = useState<OpenRoutine>();
  const [taken, setTaken] = useState<string>();
  const card = decisionCards.find((entry) => entry.id === decision);
  const push =
    decision?.startsWith("routine:") ||
    (card &&
      card.conversationId !== bot?.ownerConversationId &&
      !outsideConversations.some((outside) => outside.id === card.conversationId))
      ? decision
      : undefined;
  const linked =
    push &&
    conversations.find(({ hit }) =>
      card
        ? hit.conversationId === card.conversationId
        : push === `routine:${hit.routineId}:${hit.turnId}`,
    );
  const unresolved = Boolean(push && !linked && taken !== push);
  const resolving = unresolved && online && (routines.isLoading || pending);
  const linkFailure =
    unresolved && !resolving
      ? {
          title: "This Routine conversation did not load",
          description: online
            ? "Try again or open the Routine to check its history."
            : "Reconnect the computer and try again.",
          retryable: online,
        }
      : undefined;
  if (taken !== push && (!push || linked)) {
    setTaken(push);
    if (linked) setRoutine(linked);
  }

  // Bot unread aggregates Main and Routine messages. Main advances only its own sequence.
  const latest =
    online && !failure && !routine && !unresolved && bot && bot.lastMessageSeq > bot.readSeq
      ? bot.lastMessageSeq
      : undefined;
  const marked = useRef(0);
  useEffect(() => {
    if (latest && latest > marked.current) {
      marked.current = latest;
      mark(latest, {
        onError: () => {
          if (marked.current === latest) marked.current = 0;
        },
      });
    }
  }, [latest, mark]);

  return {
    routine,
    setRoutine,
    conversations,
    resolving,
    linkFailure,
    retryLink: () => {
      routines.invalidate();
      retry();
    },
    decision: linked ? undefined : decision,
    mainCards: decisionCards.filter(
      (card) =>
        card.conversationId === bot?.ownerConversationId ||
        outsideConversations.some((outside) => outside.id === card.conversationId),
    ),
    claimProposalUrl: routines.claimProposalUrl,
    invalidate: routines.invalidate,
  };
}
