// Sends what is written and answered in a Bot's chat. What did not leave comes back into the field, and nothing is sent
// again by itself (rule A14).
import { isModelNotReady } from "@sigo/bots/client";
import type { BotDecisionAnswer, BotDecisionCardView } from "@sigo/bots/contract";
import { useState } from "react";

import { DECISION_NOT_SENT, REPLY_NOT_SENT } from "./bot-delivery-copy.ts";
import type { BotConversationActions } from "./use-bot-conversation.ts";

export interface BotChatProblem {
  /** The card that still waits; absent when the problem belongs to none. */
  readonly cardId?: string | undefined;
  readonly text: string;
}

export function useBotChatHandlers(
  conversation: BotConversationActions,
  setDraft: (next: (current: string) => string) => void,
) {
  const [problem, setProblem] = useState<BotChatProblem | null>(null);

  /** Unless something newer is being typed. */
  function giveBack(words: string | undefined) {
    if (words) setDraft((current) => current || words);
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

  async function send(text: string): Promise<void> {
    setProblem(null);
    try {
      await conversation.sendMessage(text);
    } catch (error: unknown) {
      giveBack(text);
      // A message refused for a model that is not ready adds nothing; the card above the field says why.
      if (!isModelNotReady(error)) setProblem({ text: MESSAGE_NOT_SENT });
    }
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

  return { problem, setProblem, answerCard, replyCard, send, stop };
}

const MESSAGE_NOT_SENT = "Not sent. Check your connection and try again.";
