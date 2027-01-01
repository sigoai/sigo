// Sends what is written and answered in a Bot's chat. What did not leave comes back into the field, and nothing is sent
// again by itself (rule A14).
import {
  isAttachmentGone,
  isModelNotReady,
  memoryUndoProblem,
  messageOutcome,
  type MessageOutcome,
} from "@sigo/bots/client";
import type {
  BotDecisionAnswer,
  BotDecisionCardView,
  BotMessageInput,
  MemoryReceipt,
} from "@sigo/bots/contract";
import { withTextBack } from "@sigo/conversations/client";
import { useRef, useState } from "react";

import { DECISION_NOT_SENT, REPLY_NOT_SENT } from "./bot-delivery-copy.ts";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import type { BotPictures } from "./use-bot-pictures.ts";

export interface BotChatProblem {
  /** The card that still waits; absent when the problem belongs to none. */
  readonly cardId?: string | undefined;
  readonly text: string;
}

export function useBotChatHandlers(
  conversation: BotConversationActions,
  setDraft: (next: string | ((current: string) => string)) => void,
  pictures: Pick<BotPictures, "send">,
) {
  const [problem, setProblem] = useState<BotChatProblem | null>(null);
  const undoing = useRef(false);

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

  async function replyCard(cardId: string, text: string): Promise<void> {
    setProblem(null);
    try {
      await conversation.replyCard(cardId, text);
    } catch {
      giveBack(text);
      setProblem({ cardId, text: REPLY_NOT_SENT });
    }
  }

  const say = (message: BotMessageInput): Promise<MessageOutcome> =>
    messageOutcome(conversation.sendMessage(message), (error) => {
      giveBack(message.text);
      // A message refused for a model that is not ready adds nothing; the card above the field says why.
      if (!isModelNotReady(error)) setProblem({ text: messageNotSent(error) });
    });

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

  /** Takes back a change that the Bot made in Memory. */
  async function undoMemory(receipt: MemoryReceipt): Promise<void> {
    if (undoing.current) return;
    undoing.current = true;
    setProblem(null);
    try {
      await conversation.undoMemory(receipt.id);
    } catch (error) {
      setProblem({ text: memoryUndoProblem(error) });
    }
    undoing.current = false;
  }

  return { problem, setProblem, answerCard, replyCard, send, stop, undoMemory };
}

/** The connection is no part of it when the computer answered that it has lost what was uploaded. */
export function messageNotSent(error: unknown): string {
  return isAttachmentGone(error)
    ? "Not sent. Try again."
    : "Not sent. Check your connection and try again.";
}
