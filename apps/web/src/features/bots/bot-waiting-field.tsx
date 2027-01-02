import type { WaitingMessagesView, WaitingQuestion } from "@sigo/bots/headless";

import { BottomNotice, type MessageComposerProps } from "../../ui/index.ts";

/** In the message field while it asks whether old messages are still wanted: new words take their place. */
export const INSTEAD_OF_OLD = "Or write what you need now";

/** Whether messages that waited for hours are still wanted. Nothing is answered or deleted without a press. */
export function StillWantedNotice({
  question: { title, text, cancel, answer, onCancel, onAnswer },
}: {
  readonly question: WaitingQuestion;
}) {
  return (
    <BottomNotice
      data-slot="bot-still-wanted"
      title={title}
      text={text}
      actions={[
        { label: cancel, second: true, run: onCancel },
        { label: answer, run: onAnswer },
      ]}
    />
  );
}

/** The line above the field while a message that waits is changed in it. */
export function aboutEditing({
  editing,
  stopEditing,
}: Pick<WaitingMessagesView, "editing" | "stopEditing">): MessageComposerProps["about"] {
  return editing
    ? {
        text: "Editing your message",
        clear: "Keep the message as it was",
        onClear: stopEditing,
      }
    : undefined;
}
