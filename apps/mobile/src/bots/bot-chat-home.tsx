// Tasks, About and Settings of a Bot, as its chat fills and closes them (IOSBotChat board, decision 0255).
import type { BotSummary } from "@sigo/bots/contract";
import { unreadTasks, type LivePreviewTarget, type ReviewChangesRef } from "@sigo/bots/headless";
import type { TerminalReference } from "@sigo/terminals/contract";

import { deleteBotFromList } from "./bot-deletions.ts";
import { BotHome, type BotHomeProps } from "./bot-home.tsx";
import type { LocalTaskPlace } from "./local-task-view.tsx";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import type { BotHomeController } from "./use-bot-home.ts";

export function BotChatHome({
  home,
  place,
  conv,
  bot,
  live,
  now,
  taskHome,
  onOpenRoutine,
  onOpenOutside,
  onWrite,
  onShowTask,
  onOpenChanges,
  onOpenPreview,
  onFreshStarted,
  onForget,
  onDeleted,
  onOpenTerminal,
  link,
}: Pick<BotHomeProps, "place" | "bot" | "now" | "taskHome" | "onOpenRoutine" | "onOpenOutside"> & {
  readonly home: BotHomeController;
  readonly conv: BotConversationActions;
  readonly live: boolean;
  readonly bot: BotSummary;
  readonly onWrite: (words?: string) => void;
  readonly onShowTask: (id: string) => void;
  readonly onOpenChanges: (changes: ReviewChangesRef) => void;
  readonly onOpenPreview: (preview: LivePreviewTarget) => void;
  readonly onFreshStarted: () => void;
  /** The Bot is gone, and so is what was typed for it. */
  readonly onForget: () => void;
  readonly onDeleted: () => void;
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
} & Pick<LocalTaskPlace, "link">) {
  const { localTasks, state } = conv;
  const { environmentId, computerName } = place;
  return (
    <BotHome
      home={home}
      place={place}
      bot={bot}
      now={now}
      documents={state.documents}
      outsideConversations={state.outsideConversations}
      onOpenRoutine={onOpenRoutine}
      outsideTarget={conv.target}
      onOpenOutside={(id) => home.leave(() => onOpenOutside(id))}
      onTryAgain={conv.retry}
      modelReadiness={state.modelReadiness}
      tasks={localTasks.tasks}
      taskHome={taskHome}
      unread={unreadTasks(localTasks, !live, computerName)}
      taskPlace={{
        target: localTasks.target,
        conversation: conv.liveConversation,
        cards: localTasks.cards,
        onCorrect: localTasks.answer,
        computer: computerName,
        offline: !live,
        waitsFor: conv.waitsFor,
        link,
        onTell: (words) => home.leave(() => onWrite(words)),
        onShowInChat: (id) => home.leave(() => onShowTask(id)),
        openTerminal: (terminal, title) =>
          localTasks.hasTerminal(terminal)
            ? () => home.leave(() => onOpenTerminal({ environmentId, ...terminal }, title))
            : undefined,
        onOpenChanges: (ref) => home.leave(() => onOpenChanges(ref)),
        onOpenPreview: (preview) => home.leave(() => onOpenPreview(preview)),
      }}
      freshStart={conv.freshStart}
      onFreshStarted={() => home.leave(onFreshStarted)}
      onWrite={() => home.leave(() => onWrite())}
      onSaveDocument={conv.saveDocument}
      onChangeLevel={(autonomyLevel) => conv.updatePolicy({ autonomyLevel })}
      onChangeGuardrails={(guardrails) => conv.updatePolicy({ guardrails })}
      onTogglePause={() => conv.updateBotAction(bot.status === "paused" ? "resume" : "pause")}
      onDeleteBot={() => {
        home.leave(onDeleted);
        void deleteBotFromList({ environmentId, botId: bot.id, name: bot.name }, () =>
          conv.removeBot().then(onForget),
        );
      }}
      onOpenTerminal={(reference, title) => home.leave(() => onOpenTerminal(reference, title))}
    />
  );
}
