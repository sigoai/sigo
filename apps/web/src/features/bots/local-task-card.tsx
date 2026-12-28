import type {
  BotActionTarget,
  LocalTaskAnswer,
  LocalTaskCard as LocalTaskCardModel,
  ReviewChangesRef,
} from "@sigo/bots/headless";
import { useReviewDiff } from "@sigo/bots/headless";
import type { Ref } from "react";

import {
  AgentRequestCard,
  DelegatedAnswers,
  FailedQuestionCard,
  LeftoverChangesCard,
  ReviewCard,
  ReviewChanges,
  type DecisionCardPlace,
} from "../../ui/index.ts";
import { CardDialog } from "./card-dialog.tsx";

/** What one Local Task shows its owner, in a conversation or over a page (design decision 0208). */
export function LocalTaskCard({
  card,
  onOpenOutside,
  botName,
  place,
  onAnswer,
  onOpenChanges,
  onOpenPreview,
  onRequestChanges,
  onShowNewer,
  ref,
}: {
  readonly card: LocalTaskCardModel;
  readonly onOpenOutside?: ((id: string) => void) | undefined;
  readonly botName: string;
  readonly place: DecisionCardPlace;
  readonly onAnswer: (answer: LocalTaskAnswer) => void;
  readonly onOpenChanges: (changes: ReviewChangesRef) => void;
  readonly onOpenPreview?: (() => void) | undefined;
  /** Set where a message field takes the words; the card has a field of its own otherwise. */
  readonly onRequestChanges?: (() => void) | undefined;
  readonly onShowNewer?: (() => void) | undefined;
  readonly ref?: Ref<HTMLElement> | undefined;
}) {
  switch (card.kind) {
    case "review": {
      const { changes, view } = card;
      return (
        <ReviewCard
          origin={card.task.outsideOrigin}
          onOpenOutside={onOpenOutside}
          ref={ref}
          review={view}
          botName={botName}
          place={place}
          onAnswer={onAnswer}
          onOpenChanges={() => changes && onOpenChanges(changes)}
          onOpenPreview={onOpenPreview}
          onRequestChanges={onRequestChanges}
          onShowNewer={onShowNewer}
        />
      );
    }
    case "failure":
      return (
        <FailedQuestionCard
          origin={card.task.outsideOrigin}
          onOpenOutside={onOpenOutside}
          ref={ref}
          question={card.view}
          botName={botName}
          place={place}
          onAnswer={onAnswer}
        />
      );
    case "leftover":
      return (
        <LeftoverChangesCard ref={ref} leftover={card.view} place={place} onAnswer={onAnswer} />
      );
    case "request":
      return (
        <AgentRequestCard
          origin={card.task.outsideOrigin}
          onOpenOutside={onOpenOutside}
          ref={ref}
          request={card.view}
          place={place}
          onAnswer={onAnswer}
        />
      );
    case "answers":
      return <DelegatedAnswers answers={card.view} botName={botName} onCorrect={onAnswer} />;
  }
}

/** The whole diff of one result, read while it is open. */
export function LocalTaskChanges({
  target,
  changes,
  onClose,
}: {
  readonly target: BotActionTarget;
  readonly changes: ReviewChangesRef;
  readonly onClose: () => void;
}) {
  const { diff, showFile } = useReviewDiff(target, changes);
  return <ReviewChanges diff={diff} onClose={onClose} onShowFile={showFile} />;
}

/** `LocalTaskChanges` over the page, while `changes` names a result. */
export function LocalTaskChangesDialog({
  target,
  changes,
  onClose,
}: {
  readonly target: BotActionTarget;
  readonly changes: ReviewChangesRef | undefined;
  readonly onClose: () => void;
}) {
  return (
    <CardDialog open={changes !== undefined} label="Changes" onClose={onClose}>
      {changes && <LocalTaskChanges target={target} changes={changes} onClose={onClose} />}
    </CardDialog>
  );
}
