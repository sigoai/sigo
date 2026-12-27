import {
  isTurnErrorCard,
  type ApprovalCause,
  type ApprovalReview,
  type BotDecisionAnswer,
  type BotDecisionCardView,
} from "@sigo/bots/contract";
import type * as React from "react";

import { ApprovalText } from "./approval-text.tsx";
import { QuestionOptions } from "./bot-decision-card-question.tsx";
import { TurnErrorBody } from "./bot-decision-card-shared.tsx";
import { cn } from "./lib/utils.ts";

export interface DecisionBodyProps {
  readonly card: BotDecisionCardView;
  /** Only on a guardrail card. */
  readonly review: ApprovalReview | undefined;
  /** Only on a guardrail card. */
  readonly cause: ApprovalCause | undefined;
  readonly onShowFullText: () => void;
  readonly isStale: boolean;
  readonly disabled: boolean;
  readonly botName: string | undefined;
  readonly settingContent: React.ReactNode | undefined;
  readonly onAnswer: ((answer: BotDecisionAnswer) => void) | undefined;
}

/** The type-specific body of an open Bot Decision card. */
export function DecisionBody({
  card,
  review,
  cause,
  onShowFullText,
  isStale,
  disabled,
  botName,
  settingContent,
  onAnswer,
}: DecisionBodyProps) {
  const turnError = card.kind === "error" && isTurnErrorCard(card) ? card.payload : undefined;

  return (
    <>
      {card.kind === "question" && (
        <>
          <p className="m-0 text-body whitespace-pre-wrap">{card.payload.prompt}</p>
          {card.payload.options.length > 0 && (
            <QuestionOptions
              options={card.payload.options}
              disabled={disabled}
              onPick={(opt) => onAnswer?.({ kind: "option", optionKey: opt.key, label: opt.label })}
            />
          )}
        </>
      )}

      {/* Guardrail body */}
      {card.kind === "guardrail" && (
        <>
          <div
            data-slot="guardrail-rule-box"
            className={cn(
              // Neutral: the card's header and ring already carry the alert (decision 0148).
              "flex flex-col gap-0.5 rounded-inner bg-fill-faint px-2.5 py-2",
            )}
          >
            <span className="text-label text-fg-muted">Trigger rule</span>
            <span className="text-body font-medium">{cause?.label}</span>
          </div>
          <div className="flex flex-col gap-1.5">
            {review && (
              <ApprovalText review={review} stale={isStale} onShowFullText={onShowFullText} />
            )}
            {cause?.detail && <span className="text-label text-fg-subtle">{cause.detail}</span>}
          </div>
        </>
      )}

      {/* Turn Error body: model failure or interrupted turn (decision 0122) */}
      {turnError && (
        <TurnErrorBody payload={turnError} botName={botName ?? "The Bot"} stale={isStale} />
      )}

      {/* Setting body (extensible seam for SIGO-376/377) */}
      {card.kind === "setting" && (
        <>
          <p className="m-0 text-body whitespace-pre-wrap">{card.payload.prompt}</p>
          {settingContent}
        </>
      )}
    </>
  );
}
