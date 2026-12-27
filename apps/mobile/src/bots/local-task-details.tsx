// One Task of Bot home with what its owner can change about it, in the place of the list.
import {
  aboutTaskDraft,
  cancelTaskQuestion,
  taskDetailsView,
  type LocalTask,
} from "@sigo/bots/contract";
import { useTaskActions, type BotActionTarget } from "@sigo/bots/headless";
import { randomUUID } from "expo-crypto";
import { useState } from "react";

import { TaskDetailsCard, useConfirmDestructive } from "../ui/index.ts";

export interface LocalTaskDetailsPlace {
  readonly target: BotActionTarget;
  readonly computer: string;
  readonly offline: boolean;
  /** Leads to the message field of the Bot, with the first words of a message about the Task. */
  readonly onTell: (draft: string) => void;
  /** Leads to the cards of a Task in the conversation, when it has any there. */
  readonly showInChat: (taskId: string) => (() => void) | undefined;
}

export function LocalTaskDetails({
  task,
  botName,
  now,
  place: { target, computer, offline, onTell, showInChat },
  onClose,
}: {
  readonly task: LocalTask;
  readonly botName: string;
  readonly now: number;
  readonly place: LocalTaskDetailsPlace;
  readonly onClose: () => void;
}) {
  const actions = useTaskActions(target, task.botId, randomUUID);
  const confirm = useConfirmDestructive();
  const [notCanceled, setNotCanceled] = useState(false);
  const view = taskDetailsView(task, { botName, computer, now, offline });
  if (!view) return null;
  const show = showInChat(task.id);
  /** The list is what a later visit starts with. */
  const leave = (then: () => void) => () => {
    onClose();
    then();
  };

  return (
    <TaskDetailsCard
      view={view}
      botName={botName}
      problem={
        notCanceled
          ? `${computer} did not confirm it. Check the connection and cancel again.`
          : undefined
      }
      onSave={(words) => actions.save(task, words)}
      onTell={leave(() => onTell(aboutTaskDraft(task.title)))}
      onCancelTask={() => {
        const question = cancelTaskQuestion(task, botName);
        confirm({
          title: question.title,
          message: question.text,
          confirmLabel: question.confirm,
          cancelLabel: question.keep,
          onConfirm: () => {
            setNotCanceled(false);
            actions.cancel(task, { onError: () => setNotCanceled(true) });
          },
        });
      }}
      onShowInChat={show && leave(show)}
      onClose={onClose}
    />
  );
}
