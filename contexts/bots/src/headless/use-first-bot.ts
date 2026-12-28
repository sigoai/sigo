import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { useRef } from "react";

import { sendFirstBotMessage } from "../client.ts";
import type { FirstBot, ListBotsResponse, SendFirstBotMessageResponse } from "../contract.ts";
import { botMutationPolicy, requireLiveBot, type BotActionTarget } from "./bot-actions.ts";
import { botMutationScope, patchBotCatalog } from "./bot-cache.ts";

/** The Bot that the first message would make, while the computer has none (ADR-0118). */
export function firstBotOf(
  catalog: Pick<ListBotsResponse, "bots" | "firstBot"> | undefined,
): FirstBot | undefined {
  return catalog?.bots.length === 0 ? catalog.firstBot : undefined;
}

/** Sends the message that makes the first Bot. The same words sent again are the same message. */
export function useSendFirstBotMessage(
  target: BotActionTarget,
  operationId: () => string,
): UseMutationResult<SendFirstBotMessageResponse, Error, string> {
  const client = useQueryClient();
  const current = botMutationScope(client, target.environmentKey);
  const unanswered = useRef<{ readonly text: string; readonly operationId: string }>(undefined);
  return useMutation({
    ...botMutationPolicy,
    mutationFn(text: string) {
      requireLiveBot(target);
      // The answer to a message that arrived can be lost, so the next try must not say it twice.
      if (unanswered.current?.text !== text)
        unanswered.current = { text, operationId: operationId() };
      return sendFirstBotMessage(target.rpc, unanswered.current, target.mutationSignal?.(60_000));
    },
    onSuccess({ bot }) {
      unanswered.current = undefined;
      if (current()) patchBotCatalog(client, target.environmentKey, bot);
    },
  });
}
