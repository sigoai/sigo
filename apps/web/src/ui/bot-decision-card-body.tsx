import {
  isTurnErrorCard,
  formatApprovalCut,
  type ApprovalReviewField,
  type ApprovalCause,
  type ApprovalReview,
  type BotDecisionAnswer,
  type BotDecisionCardView,
} from "@sigo/bots/contract";
import type * as React from "react";

import { ApprovalText, ShowFullTextButton } from "./approval-text.tsx";
import { QuestionOptions } from "./bot-decision-card-question.tsx";
import { TurnErrorBody } from "./bot-decision-card-shared.tsx";
import { Button } from "./button.tsx";
import { cn } from "./lib/utils.ts";

export interface DecisionBodyProps {
  readonly card: BotDecisionCardView;
  /** Only on a guardrail card. */
  readonly review: ApprovalReview | undefined;
  /** Only on a guardrail card. */
  readonly cause: ApprovalCause | undefined;
  readonly onShowFullText: () => void;
  readonly fullTextOpened: boolean;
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
  fullTextOpened,
  isStale,
  disabled,
  botName,
  settingContent,
  onAnswer,
}: DecisionBodyProps) {
  const turnError = card.kind === "error" && isTurnErrorCard(card) ? card.payload : undefined;

  if (card.kind === "question" && card.payload.proposal && review) {
    const [description, ...checks] = review.fields;
    return (
      <>
        {description && <ProposalText field={description} />}
        <div className="flex flex-col gap-1.5">
          <h4 className="m-0 text-body font-medium text-fg-muted">It is done when</h4>
          <ul className="m-0 list-disc space-y-1 pl-5">
            {checks.map((field) => (
              <li key={field.label}>
                <ProposalText field={field} />
              </li>
            ))}
          </ul>
        </div>
        <p className="m-0 text-label text-fg-muted">
          {botName ?? "The Bot"} wrote this from what was said there. Start gives it to an agent, as
          if you had asked.
        </p>
        {review.state === "closed" && (
          <>
            <ShowFullTextButton onClick={onShowFullText} />
            <p className="m-0 text-label text-fg-muted">{review.reason}</p>
          </>
        )}
        <div className="flex flex-wrap gap-2">
          {card.payload.options.map((option) => {
            const start = option.key === "start";
            function answer() {
              onAnswer?.({
                kind: "option",
                optionKey: option.key,
                label: option.label,
                ...(start && fullTextOpened && { fullTextOpened: true }),
              });
            }
            return (
              <Button
                key={option.key}
                type="button"
                variant={start ? "primary" : "secondary"}
                disabled={disabled || (start && review.state !== "ready")}
                onClick={answer}
                onKeyDown={(event) => {
                  if (start && event.key === "Enter") {
                    event.preventDefault();
                    event.stopPropagation();
                    if (event.metaKey || event.ctrlKey) answer();
                  }
                }}
              >
                {option.label}
              </Button>
            );
          })}
        </div>
      </>
    );
  }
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

function ProposalText({ field }: { readonly field: ApprovalReviewField }) {
  return (
    <p dir="auto" className="m-0 text-body-lg wrap-anywhere whitespace-pre-wrap text-fg">
      {field.text}
      {field.hidden > 0 && (
        <strong className="block pt-1 text-label font-semibold">
          {formatApprovalCut(field.hidden)}
        </strong>
      )}
    </p>
  );
}
