import {
  aboutTaskDraft,
  cancelTaskQuestion,
  taskDetailsView,
  type LocalTask,
  type TaskDetailsView,
} from "@sigo/bots/contract";
import { useTaskActions, type BotActionTarget } from "@sigo/bots/headless";
import { useState } from "react";

import { confirm, TaskDetailsCard, toast } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { CardDialog } from "./card-dialog.tsx";

const newOperationId = () => `web_${crypto.randomUUID()}`;

interface TaskDetailsProps {
  readonly target: BotActionTarget;
  readonly botName: string;
  readonly computer: string;
  /** Leads to the message field of the Bot, with the first words of a message about the Task. */
  readonly onTell: (draft: string) => void;
  /** Undefined when the conversation shows no card of the Task. */
  readonly onShowInChat?: (() => void) | undefined;
  readonly onClose: () => void;
}

/** One Task with what its owner can change about it. It closes by itself when the Task is over. */
export function TaskDetailsDialog({
  task,
  offline,
  closeOnRouteChange,
  onTell,
  onShowInChat,
  ...props
}: TaskDetailsProps & {
  /** Undefined while none is open. */
  readonly task: LocalTask | undefined;
  readonly offline: boolean;
  readonly closeOnRouteChange?: boolean | undefined;
}) {
  const { botName, computer, onClose } = props;
  const now = useNow();
  /** What a button of the card leads to. It runs when the dialog is gone, so it can take the focus. */
  const [next, setNext] = useState<() => void>();
  const view = task && taskDetailsView(task, { botName, computer, now, offline });

  function leave(then: () => void) {
    setNext(() => () => {
      setNext(undefined);
      then();
    });
    onClose();
  }

  return (
    <CardDialog
      open={view !== undefined}
      label={view?.title ?? "Task"}
      closeOnRouteChange={closeOnRouteChange}
      focusAfter={next}
      onClose={onClose}
    >
      {task && view && (
        <TaskDetails
          key={task.id}
          {...props}
          task={task}
          view={view}
          onTell={(draft) => leave(() => onTell(draft))}
          onShowInChat={onShowInChat && (() => leave(onShowInChat))}
        />
      )}
    </CardDialog>
  );
}

function TaskDetails({
  target,
  task,
  view,
  botName,
  computer,
  onTell,
  onShowInChat,
  onClose,
}: TaskDetailsProps & { readonly task: LocalTask; readonly view: TaskDetailsView }) {
  const actions = useTaskActions(target, task.botId, newOperationId);

  async function cancel() {
    const { confirm: confirmText, keep, text, title } = cancelTaskQuestion(task, botName);
    const sure = await confirm({ title, description: text, confirmText, cancelText: keep });
    if (!sure) return;
    actions.cancel(task, {
      onError: () =>
        toast.error(`${computer} did not confirm it. Check the connection and cancel again.`),
    });
  }

  return (
    <TaskDetailsCard
      view={view}
      botName={botName}
      onSave={(words) => actions.save(task, words)}
      onTell={() => onTell(aboutTaskDraft(task.title))}
      onCancelTask={() => void cancel()}
      onShowInChat={onShowInChat}
      onClose={onClose}
    />
  );
}
