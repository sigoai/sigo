import {
  useReviewDiff,
  type BotActionTarget,
  type LocalTaskAnswer,
  type LocalTaskCard as LocalTaskCardModel,
  type ReviewChangesRef,
} from "@sigo/bots/headless";

import { backItem } from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { ScreenModal } from "../page-header/screen-modal.tsx";
import { AgentRequestCard } from "../ui/patterns/review-card/AgentRequestCard.tsx";
import type { DecisionCardPlace } from "../ui/patterns/review-card/cardParts.tsx";
import { DelegatedAnswers } from "../ui/patterns/review-card/DelegatedAnswers.tsx";
import { FailedQuestionCard } from "../ui/patterns/review-card/FailedQuestionCard.tsx";
import { LeftoverChangesCard } from "../ui/patterns/review-card/LeftoverChangesCard.tsx";
import { ReviewCard } from "../ui/patterns/review-card/ReviewCard.tsx";
import { ReviewChanges } from "../ui/patterns/review-card/ReviewChanges.tsx";

/** What one Local Task shows its owner, in a conversation or on Home (decisions 0208 and 0225). */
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
}: {
  readonly card: LocalTaskCardModel;
  readonly onOpenOutside?: ((id: string) => void) | undefined;
  readonly botName: string;
  readonly place: DecisionCardPlace;
  readonly onAnswer: (answer: LocalTaskAnswer) => void;
  readonly onOpenChanges: (changes: ReviewChangesRef) => void;
  readonly onOpenPreview?: (() => void) | undefined;
  /** In a conversation the message field takes what should change. */
  readonly onRequestChanges?: (() => void) | undefined;
  readonly onShowNewer?: (() => void) | undefined;
}) {
  switch (card.kind) {
    case "review": {
      const { changes, view } = card;
      return (
        <ReviewCard
          origin={card.task.outsideOrigin}
          onOpenOutside={onOpenOutside}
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
          question={card.view}
          botName={botName}
          place={place}
          onAnswer={onAnswer}
        />
      );
    case "leftover":
      return <LeftoverChangesCard leftover={card.view} place={place} onAnswer={onAnswer} />;
    case "request":
      return (
        <AgentRequestCard
          origin={card.task.outsideOrigin}
          onOpenOutside={onOpenOutside}
          request={card.view}
          place={place}
          onAnswer={onAnswer}
        />
      );
    case "answers":
      return <DelegatedAnswers answers={card.view} botName={botName} onCorrect={onAnswer} />;
  }
}

/** The whole diff of one result: a page of its own, read while it is open. */
export function LocalTaskChangesPage({
  target,
  changes,
  onClose,
}: {
  readonly target: BotActionTarget;
  readonly changes: ReviewChangesRef;
  readonly onClose: () => void;
}) {
  const { diff, showFile } = useReviewDiff(target, changes);
  return (
    <ScreenModal
      screenId="local-task-changes"
      presentation="fullScreenModal"
      gestureEnabled={false}
      onDismiss={onClose}
    >
      <PageStack
        header={{ title: "Changes", left: [backItem({ title: "Back", onPress: onClose })] }}
      >
        <ReviewChanges diff={diff} onClose={onClose} onShowFile={showFile} />
      </PageStack>
    </ScreenModal>
  );
}
