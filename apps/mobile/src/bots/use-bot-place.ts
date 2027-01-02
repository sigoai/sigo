import { GONE_TASK_NOTICE, type BotPlace } from "@sigo/bots/contract";
import { useEffect, useEffectEvent } from "react";

import { useLinkedMessage } from "./linked-message.tsx";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import type { BotHomeController } from "./use-bot-home.ts";

/** The place on the page of a Bot that a link leads to, as the parts of the page take it. */
export function useBotPlace(
  link: BotPlace | undefined,
  {
    conv,
    live,
    home,
    say,
  }: {
    readonly conv: Pick<BotConversationActions, "state" | "loadingConversation" | "localTasks">;
    readonly live: boolean;
    readonly home: Pick<BotHomeController, "open">;
    readonly say: (text: string) => void;
  },
) {
  const inTask = link?.task !== undefined ? link : undefined;
  const inRoutine = link?.decision?.startsWith("routine:") ? link : undefined;
  const isRead = conv.state.bot !== undefined && !conv.loadingConversation;
  const lit = useLinkedMessage(inTask || inRoutine ? undefined : link, {
    items: isRead ? conv.state.items : undefined,
    settled: live,
    say,
  });
  const { tasks } = conv.localTasks;
  const openTask = useEffectEvent((taskId: string) => {
    if (tasks?.some(({ id }) => id === taskId)) home.open({ page: "task", taskId });
    else say(GONE_TASK_NOTICE);
  });
  const areTasksRead = tasks !== undefined;
  useEffect(() => {
    if (inTask?.task !== undefined && areTasksRead) openTask(inTask.task);
  }, [inTask, areTasksRead]);
  return {
    lit,
    inTask,
    inRoutine,
  };
}
