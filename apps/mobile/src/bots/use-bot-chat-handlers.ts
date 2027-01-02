// Sends what is written and answered in a Bot's chat. What did not leave comes back into the field, and nothing is sent
// again by itself (rule A14).
import {
  isAttachmentGone,
  isModelNotReady,
  messageOutcome,
  type MessageOutcome,
} from "@sigo/bots/client";
import {
  memoryWithout,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotMessageInput,
  type MemoryReceipt,
} from "@sigo/bots/contract";
import { withTextBack } from "@sigo/conversations/client";
import { useRef, useState } from "react";

import { DECISION_NOT_SENT, REPLY_NOT_SENT } from "./bot-delivery-copy.ts";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import type { BotPictures } from "./use-bot-pictures.ts";
import type { GoingMessages } from "./use-going-message.ts";

export interface BotChatProblem {
  /** The card that still waits; absent when the problem belongs to none. */
  readonly cardId?: string | undefined;
  readonly text: string;
}

export function useBotChatHandlers(
  conversation: BotConversationActions,
  setDraft: (next: string | ((current: string) => string)) => void,
  pictures: Pick<BotPictures, "send">,
  messages: Pick<GoingMessages, "go" | "arrive" | "drop">,
  /** The words of a message leave the field now, for the row with this ID. */
  onLeave: (id: string, text: string) => void,
) {
  const [problem, setProblem] = useState<BotChatProblem | null>(null);
  const forgetting = useRef(false);

  function giveBack(words: string | undefined) {
    if (words) setDraft((current) => withTextBack(current, words));
  }

  async function answerCard(card: BotDecisionCardView, answer: BotDecisionAnswer): Promise<void> {
    const words = "note" in answer ? answer.note : undefined;
    setProblem(null);
    try {
      const res = await conversation.answerCard(card.id, card.version, answer);
      if (res.ok) return;
      giveBack(words);
      if (res.reason === "expired") setProblem({ text: "This request has expired." });
      else if (res.reason === "invalid_answer")
        setProblem({ cardId: card.id, text: `Not sent. ${res.detail ?? "Try again."}` });
      else setProblem({ text: "Already handled on another device." });
    } catch {
      giveBack(words);
      setProblem({ cardId: card.id, text: DECISION_NOT_SENT });
    }
  }

  function leave(text: string): string {
    const id = messages.go(text);
    onLeave(id, text);
    return id;
  }

  async function replyCard(cardId: string, text: string): Promise<void> {
    setProblem(null);
    const id = leave(text);
    try {
      await conversation.replyCard(cardId, text);
      messages.arrive(id);
    } catch {
      messages.drop(id);
      giveBack(text);
      setProblem({ cardId, text: REPLY_NOT_SENT });
    }
  }

  async function say(message: BotMessageInput): Promise<MessageOutcome> {
    // Pictures alone come with the message from the computer.
    const id = message.text === "" ? undefined : leave(message.text);
    const outcome = await messageOutcome(conversation.sendMessage(message), (error) => {
      giveBack(message.text);
      // A message refused for a model that is not ready adds nothing; the card above the field says why.
      if (!isModelNotReady(error)) setProblem({ text: messageNotSent(error) });
    });
    if (id !== undefined) messages[outcome === "sent" ? "arrive" : "drop"](id);
    return outcome;
  }

  /** The words stay in the field until its pictures are there. */
  async function send(text: string): Promise<void> {
    setProblem(null);
    await pictures.send(text, () => setDraft(""), say);
  }

  async function stop(): Promise<void> {
    const { activeTurn } = conversation.state;
    if (!activeTurn || conversation.stopping) return;
    setProblem(null);
    try {
      await conversation.stopTurn(activeTurn.turnId);
    } catch (error) {
      setProblem({ text: error instanceof Error ? error.message : "Not stopped. Try again." });
    }
  }

  /** Takes a line that the Bot wrote out of Memory again. */
  async function forget(receipt: MemoryReceipt): Promise<void> {
    // A save puts the whole text in its place, so the next one starts from what this one left.
    const content = memoryWithout(conversation.state.documents, receipt);
    if (content === undefined || forgetting.current) return;
    forgetting.current = true;
    setProblem(null);
    try {
      await conversation.saveDocument("memory", content);
    } catch {
      setProblem({ text: "Could not undo it. The line is still in Memory. Try again." });
    }
    forgetting.current = false;
  }

  return { problem, setProblem, answerCard, replyCard, send, stop, forget };
}

/** The connection is no part of it when the computer answered that it has lost what was uploaded. */
export function messageNotSent(error: unknown): string {
  return isAttachmentGone(error)
    ? "Not sent. Try again."
    : "Not sent. Check your connection and try again.";
}
