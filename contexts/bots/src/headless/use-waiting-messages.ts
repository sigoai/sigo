import { useRef, useState } from "react";

import {
  stillWantedWords,
  waitedFor,
  type MessageAction,
  type StillWanted,
  type WaitingMessage,
  type WaitingMessages,
  type WaitingOutcome,
  type WaitingPlace,
} from "../contract.ts";

export interface WaitingQuestion extends StillWanted {
  readonly onCancel: () => void;
  readonly onAnswer: () => void;
}

export interface WaitingMessagesView {
  /** What stands in the message field: the words of the message that is changed, else the draft. */
  readonly draft: string;
  readonly onDraftChange: (text: string) => void;
  readonly editing: boolean;
  /** Leaves the message as it was. */
  readonly stopEditing: () => void;
  /** Whether it is one of the messages that wait, so that it can be changed. */
  readonly find: (id: string) => WaitingMessage | undefined;
  /** It was canceled here, and its row says so. */
  readonly isCanceled: (id: string) => boolean;
  /** Where a message that waits has its words. */
  readonly shows: (id: string) => WaitingPlace;
  /** `Edit`, `Cancel` or `Undo` was pressed. */
  readonly act: (id: string, action: Extract<MessageAction, "edit" | "cancel" | "undo">) => void;
  /** The one question about all that are old. */
  readonly question: WaitingQuestion | undefined;
  /**
   * Takes the words for the message that is changed or asked about, and out of the field. `false`: they are a message of
   * their own.
   */
  readonly take: (
    text: string,
    how: {
      /** `question` stands above the field. Otherwise the words have nothing to do with it. */
      readonly asked: boolean;
      /** Images or files go with the words. */
      readonly withFiles: boolean;
    },
  ) => boolean;
}

const TOO_LATE = "This message is on its way already, or open in another window.";
const IN_THE_FIELD = "Your new words are in the field.";

/**
 * Changing, canceling and asking about messages that wait (decision 0272), the same on every client and wherever the
 * messages are kept. The draft of the conversation stays untouched while a message is changed in the field.
 */
export function useWaitingMessages(
  waiting: WaitingMessages,
  {
    conversation,
    computerName,
    draft,
    onDraftChange,
    onWrite,
    onProblem,
  }: {
    /** Another one is another field. */
    readonly conversation: string;
    readonly computerName: string;
    readonly draft: string;
    readonly onDraftChange: (next: string | ((current: string) => string)) => void;
    /** Gives the message field the keyboard. */
    readonly onWrite: () => void;
    readonly onProblem: (text: string) => void;
  },
): WaitingMessagesView {
  const [edit, setEdit] = useState<{
    readonly conversation: string;
    readonly id: string;
    readonly text: string;
  }>();
  /** The message that `Edit` was pressed on last, until it is known whether it can be changed. */
  const opening = useRef<{ readonly id: string }>(undefined);
  const editing = edit?.conversation === conversation ? edit : undefined;
  const { list } = waiting;
  const asked = list.filter(({ asks }) => asks !== undefined);
  const newest = list.findLast((message) => message.for !== undefined)?.id;
  const order = new Map(list.map(({ id }, index) => [id, index]));

  /** Nothing when it was done. Without an answer it may have been done, so nobody is told that it was not. */
  function problemOf(outcome: WaitingOutcome): string | undefined {
    if (outcome === "done") return undefined;
    return outcome === "conflict"
      ? TOO_LATE
      : `${computerName} did not confirm it. Check the message, then try again.`;
  }

  function report(done: Promise<WaitingOutcome>) {
    void done.then((outcome) => {
      const problem = problemOf(outcome);
      if (problem) onProblem(problem);
      return outcome;
    });
  }

  async function startEditing(id: string) {
    const message = list.find((each) => each.id === id);
    if (!message) return;
    if (editing) waiting.release(editing.id);
    // The answer for another one can still be on its way. Without this it would be held until the page is left.
    if (opening.current && opening.current.id !== id) waiting.release(opening.current.id);
    const mine = { id };
    opening.current = mine;
    const outcome = await waiting.hold(id);
    if (opening.current !== mine) {
      if (outcome === "done" && opening.current?.id !== id) waiting.release(id);
      return;
    }
    opening.current = undefined;
    const problem = problemOf(outcome);
    if (problem) return onProblem(problem);
    setEdit({ conversation, id, text: message.text });
    onWrite();
  }

  function stopEditing() {
    if (!editing) return;
    waiting.release(editing.id);
    setEdit(undefined);
  }

  async function replace(id: string, text: string) {
    const problem = problemOf(await waiting.change(id, text));
    if (!problem) return;
    // The words are not lost, and nobody sends them without a press.
    onDraftChange((current) => (current ? `${text}\n${current}` : text));
    onProblem(`${problem} ${IN_THE_FIELD}`);
  }

  let question: WaitingQuestion | undefined;
  const [oldest] = asked;
  if (oldest?.for && !editing) {
    const ids = asked.map(({ id }) => id);
    question = {
      ...stillWantedWords(asked.length, oldest.asks?.waited, waitedFor(oldest.for, computerName)),
      onCancel: () => report(waiting.cancel(ids)),
      onAnswer: () => report(waiting.confirm(ids)),
    };
  }

  return {
    draft: editing ? editing.text : draft,
    onDraftChange: (text) => (editing ? setEdit({ ...editing, text }) : onDraftChange(text)),
    editing: editing !== undefined,
    stopEditing,
    find: (id) => list.find((message) => message.id === id),
    isCanceled: (id) => waiting.canceled?.has(id) ?? false,
    shows(id) {
      if (id === editing?.id) return "editing";
      // What is behind a question or a message that is changed waits for that, and the field says it.
      const behind = editing && (order.get(id) ?? 0) > (order.get(editing.id) ?? 0);
      return id === newest && !question && !behind ? "line" : "beside";
    },
    act(id, action) {
      if (action === "edit") return void startEditing(id);
      if (action === "undo") return report(waiting.restore(id));
      if (id === editing?.id) stopEditing();
      report(waiting.cancel([id]));
    },
    question,
    take(text, { asked: isAsked, withFiles }) {
      waiting.settle();
      if (editing) {
        if (text) {
          setEdit(undefined);
          void replace(editing.id, text);
        }
        return true;
      }
      if (!question || !isAsked) return false;
      const ids = asked.map(({ id }) => id);
      const last = ids.pop();
      if (last === undefined) return false;
      if (withFiles || !text || asked.at(-1)?.begun) {
        // Files go with a message of their own, which then takes the place of all of them.
        report(waiting.cancel([...ids, last]).finally(waiting.settle));
        return false;
      }
      onDraftChange("");
      if (ids.length > 0) report(waiting.cancel(ids).finally(waiting.settle));
      void replace(last, text);
      return true;
    },
  };
}
