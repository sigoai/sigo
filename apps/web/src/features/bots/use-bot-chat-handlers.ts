import { isModelNotReady } from "@sigo/bots/client";
import type {
  BotAutonomyLevel,
  BotDecisionAnswer,
  BotDecisionCardView,
  BotDocumentKind,
  BotSummary,
  BotTerminalRef,
} from "@sigo/bots/contract";
import type { useNavigate } from "@tanstack/react-router";

import { toast } from "../../ui/index.ts";
import { forgetBotDocumentDrafts } from "./bot-document-drafts.ts";
import type { BotTimelineHandle } from "./bot-timeline.tsx";
import type { useBotConversation } from "./bots-api.ts";

type BotChatController = ReturnType<typeof useBotConversation>;
type BotChatRoutines = {
  readonly claimProposalUrl: {
    mutate: (
      cardId: string,
      options: {
        onSuccess: (claimed: { readonly oneTimeWebhookUrl?: string | null | undefined }) => void;
      },
    ) => void;
  };
  readonly invalidate: () => void;
};

interface UseBotChatHandlersOptions {
  readonly environmentId: string;
  readonly bot: BotSummary | undefined;
  readonly isPaused: boolean;
  readonly activeTurn: BotChatController["view"]["activeTurn"];
  readonly conversation: BotChatController;
  readonly routines: BotChatRoutines;
  readonly navigate: ReturnType<typeof useNavigate>;
  readonly timelineRef: { readonly current: BotTimelineHandle | null };
  readonly replyingToCard: BotDecisionCardView | null;
  readonly setReplyingToCard: (card: BotDecisionCardView | null) => void;
  readonly setComposerDraft: (value: string) => void;
  readonly setClaimedWebhookUrl: (
    value: { readonly title: string; readonly url: string; readonly copied: boolean } | null,
  ) => void;
  readonly openTerminal: (terminal: BotTerminalRef) => void;
}

export interface BotChatHandlers {
  readonly handleOpenTerminal: (terminal: BotTerminalRef) => void;
  readonly handleStop: () => void;
  readonly handleSend: (text: string) => void;
  readonly handleAnswerCard: (card: BotDecisionCardView, answer: BotDecisionAnswer) => void;
  readonly handleCorrectDelegated: (delegatedAnswerId: string, correction: string) => void;
  readonly handleUpdateAutonomy: (autonomyLevel: BotAutonomyLevel) => void;
  readonly handleSelectTask: (taskId: string) => void;
  readonly handleSaveDocument: (
    kind: BotDocumentKind,
    content: string,
    options?: { readonly silent?: boolean | undefined },
  ) => Promise<void>;
  readonly handleTogglePause: () => void;
  readonly handleDelete: () => void;
}

/**
 * Conversation action handlers: send, stop, decision answers, delegated corrections, autonomy,
 * document saves, pause/resume, and delete.
 */
export function useBotChatHandlers({
  environmentId,
  bot,
  isPaused,
  activeTurn,
  conversation,
  routines,
  navigate,
  timelineRef,
  replyingToCard,
  setReplyingToCard,
  setComposerDraft,
  setClaimedWebhookUrl,
  openTerminal,
}: UseBotChatHandlersOptions): BotChatHandlers {
  function handleOpenTerminal(terminal: BotTerminalRef) {
    openTerminal(terminal);
  }

  function handleStop() {
    if (!activeTurn || conversation.stopTurn.isPending) return;
    conversation.stopTurn.mutate(activeTurn.turnId, {
      onError: (error) => toast.error(error.message),
    });
  }

  function handleSend(text: string) {
    if (replyingToCard) {
      const targetCard = replyingToCard;
      setReplyingToCard(null);
      conversation.replyDecision.mutate(
        { cardId: targetCard.id, text },
        {
          onError() {
            toast.error("Could not send reply. Please try again.");
          },
        },
      );
      return;
    }
    conversation.sendMessage.mutate(text, {
      onError(error) {
        if (isModelNotReady(error)) {
          // Nothing was added; the fix card shows from the readiness the refusal streams (decision 0122).
          setComposerDraft(text);
          return;
        }
        toast.error("Could not send message. Please try again.");
      },
    });
  }

  function handleAnswerCard(card: BotDecisionCardView, answer: BotDecisionAnswer) {
    conversation.answerDecision.mutate(
      {
        cardId: card.id,
        expectedVersion: card.version,
        answer,
        deviceLabel: "This computer",
      },
      {
        onSuccess(res) {
          if (!res.ok) {
            if (res.reason === "expired") {
              toast.error("This request has expired.");
            } else if (res.reason === "conflict" && res.detail) {
              toast.info(res.detail);
            } else if (res.reason === "already_settled" || res.reason === "conflict") {
              toast.info(
                res.card?.answeredBy
                  ? `Already handled on ${res.card.answeredBy}.`
                  : "Already handled on another device.",
              );
            } else {
              toast.error("Could not submit decision.");
            }
            return;
          }
          if (
            card.kind === "setting" &&
            card.payload.settingKind === "automation" &&
            "decision" in answer &&
            answer.decision === "confirm"
          ) {
            routines.invalidate();
            routines.claimProposalUrl.mutate(card.id, {
              onSuccess(claimed) {
                if (claimed.oneTimeWebhookUrl) {
                  setClaimedWebhookUrl({
                    title: card.payload.title,
                    url: claimed.oneTimeWebhookUrl,
                    copied: false,
                  });
                }
              },
            });
          }
        },
        onError() {
          toast.error("Could not submit decision. Please try again.");
        },
      },
    );
  }

  function handleCorrectDelegated(delegatedAnswerId: string, correction: string) {
    conversation.correctDelegated.mutate(
      { delegatedAnswerId, correction },
      {
        onSuccess() {
          toast.success("Sent correction override.");
        },
        onError() {
          toast.error("Could not send correction override.");
        },
      },
    );
  }

  function handleUpdateAutonomy(autonomyLevel: BotAutonomyLevel) {
    conversation.updatePolicy.mutate(
      { autonomyLevel },
      {
        onSuccess() {
          toast.success("Updated autonomy level.");
        },
        onError() {
          toast.error("Could not update autonomy level.");
        },
      },
    );
  }

  function handleSelectTask(taskId: string) {
    timelineRef.current?.scrollToTask(taskId);
  }

  async function handleSaveDocument(
    kind: BotDocumentKind,
    content: string,
    options?: { readonly silent?: boolean | undefined },
  ) {
    await conversation.saveDocument.mutateAsync({ kind, content });
    if (!options?.silent) {
      toast.success(`Saved ${kind === "soul" ? "SOUL.md" : "MEMORY.md"}`);
    }
  }

  function handleTogglePause() {
    conversation.updateBot.mutate(
      { action: isPaused ? "resume" : "pause" },
      {
        onSuccess(res) {
          toast.success(
            res.bot.status === "paused" ? `${res.bot.name} paused` : `${res.bot.name} resumed`,
          );
        },
        onError() {
          toast.error("Could not update Bot status.");
        },
      },
    );
  }

  function handleDelete() {
    conversation.deleteBot.mutate(undefined, {
      onSuccess() {
        setComposerDraft("");
        if (bot) forgetBotDocumentDrafts({ environmentId, botId: bot.id });
        toast.success(`Deleted ${bot?.name ?? "Bot"}`);
        void navigate({ to: "/" });
      },
      onError() {
        toast.error("Could not delete Bot.");
      },
    });
  }

  return {
    handleOpenTerminal,
    handleStop,
    handleSend,
    handleAnswerCard,
    handleCorrectDelegated,
    handleUpdateAutonomy,
    handleSelectTask,
    handleSaveDocument,
    handleTogglePause,
    handleDelete,
  };
}
