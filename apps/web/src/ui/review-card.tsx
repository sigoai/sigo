import {
  checkedCount,
  computerLabel,
  fileCountLabel,
  noDiffText,
  offlineNotice,
  reviewLine,
  type ReviewAnswer,
  type ReviewPictureView,
  type ReviewView,
} from "@sigo/bots/contract";
import { ChevronRight, Play } from "lucide-react";
import { useState, type KeyboardEvent, type Ref } from "react";

import { CardBones, isCardShortcut } from "./decision-card-marks.tsx";
import {
  CardActions,
  CardBlock,
  CardButton,
  CardClose,
  CardEffect,
  CardFooter,
  CardHeader,
  CardMissing,
  CardNote,
  CardProblem,
  CardQuietButton,
  CardSmallButton,
  CardText,
  CardWayOut,
  DecisionCardSurface,
  SettledLineButton,
  type DecisionCardPlace,
} from "./decision-card-parts.tsx";
import { DecisionOrigin, type DecisionOriginProps } from "./decision-origin.tsx";
import { cn } from "./lib/utils.ts";
import { ReviewChecklist } from "./review-checklist.tsx";
import { ReviewResultLine } from "./review-result-line.tsx";

export interface ReviewCardProps {
  readonly review: ReviewView;
  readonly botName: string;
  readonly origin?: DecisionOriginProps["origin"];
  readonly onOpenOutside?: DecisionOriginProps["onOpenOutside"];
  readonly place: DecisionCardPlace;
  readonly onAnswer: (answer: ReviewAnswer) => void;
  /** Opens the whole diff, which `ReviewChanges` shows. */
  readonly onOpenChanges: () => void;
  readonly onOpenPicture?: ((id: string) => void) | undefined;
  readonly onOpenPreview?: (() => void) | undefined;
  /** In a conversation the message field takes what should change. Without it the card has a field of its own. */
  readonly onRequestChanges?: (() => void) | undefined;
  /** Leads to the revision that replaced this one. */
  readonly onShowNewer?: (() => void) | undefined;
  /** What opens because it needs you has the focus on its card (rule A16); the host puts it there. */
  readonly ref?: Ref<HTMLElement> | undefined;
}

const ROW_FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

/** One Delivery revision of a Local Task, put before its owner (design decision 0208, rules A20 to A23). */
export function ReviewCard({
  review,
  botName,
  origin,
  onOpenOutside,
  place,
  onAnswer,
  onOpenChanges,
  onOpenPicture,
  onOpenPreview,
  onRequestChanges,
  onShowNewer,
  ref,
}: ReviewCardProps) {
  /** What should change; undefined until `Request changes...` was pressed. */
  const [feedback, setFeedback] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const { review: state, taskTitle, checklist, changes } = review;
  const line = reviewLine(review);
  const delivery = state.state === "open" ? state.delivery : undefined;
  const ready = delivery !== undefined && delivery.state !== "sending";
  const superseded = state.state === "superseded" && line === undefined ? state : undefined;
  const count = superseded ? undefined : checkedCount(checklist);
  const away = place.kind === "needsYou";

  function accept() {
    if (ready) onAnswer({ kind: "accept" });
  }

  function requestChanges() {
    const text = feedback?.trim();
    if (ready && text) onAnswer({ kind: "request_changes", feedback: text });
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (feedback !== undefined || !ready || !isCardShortcut(event)) return;
    event.preventDefault();
    accept();
  }

  const card = (
    <DecisionCardSurface
      ref={ref}
      aria-label={`Review: ${taskTitle}`}
      data-slot="review-card"
      data-state={state.state}
      place={place.kind}
      tabIndex={ready ? 0 : -1}
      onKeyDown={onKeyDown}
      className={superseded && "text-fg-muted"}
    >
      <CardHeader
        place={place}
        what={away ? `Review \u00b7 ${computerLabel(place.computer)}` : undefined}
        waiting={review.waiting}
      />
      {!superseded && review.pictures.length > 0 && (
        <Pictures pictures={review.pictures} onOpen={onOpenPicture} />
      )}
      <div className="flex items-baseline gap-4">
        <h3 className="m-0 min-w-0 flex-1 text-title leading-5.5 font-semibold text-pretty wrap-anywhere">
          {taskTitle}
        </h3>
        {count && <span className="flex-none text-fg-muted tabular-nums">{count}</span>}
      </div>
      <DecisionOrigin origin={origin} onOpenOutside={onOpenOutside} />
      {/* In the conversation the Bot has just said it, unless the card would say nothing at all. */}
      {away && review.conclusion && (
        <div className="mt-0.5">
          <CardText raw>{review.conclusion}</CardText>
        </div>
      )}
      {!review.conclusion && (away || checklist.length === 0) && review.agentSummary && (
        <div className="mt-0.5">
          <CardText raw>
            <span className="text-fg-subtle">The agent says:</span> {review.agentSummary}
          </CardText>
        </div>
      )}

      {superseded && (
        <CardBlock title="There is a newer result" text="This one can no longer be accepted.">
          {onShowNewer && (
            <CardSmallButton className="mt-2.5" onClick={onShowNewer}>
              Show it
            </CardSmallButton>
          )}
        </CardBlock>
      )}
      {state.state === "offline" && <CardBlock {...offlineNotice(state, "accept it")} />}

      {!superseded && <ReviewChecklist items={checklist} onOpenPreview={onOpenPreview} />}
      {changes.kind !== "files" && !superseded && (
        <p className="m-0 mt-4 text-body-lg leading-5.25 wrap-anywhere text-fg-muted">
          {noDiffText(changes)}
        </p>
      )}
      {changes.kind === "files" && changes.note && (
        <p className="m-0 mt-1 wrap-anywhere text-fg-muted">{changes.note}</p>
      )}
      {changes.kind === "files" && changes.missing && <CardMissing lines={changes.missing} />}

      {feedback !== undefined && !line && (
        <CardNote
          label="What should change?"
          value={feedback}
          readOnly={!ready}
          onChange={setFeedback}
          onSend={requestChanges}
          onCancel={() => setFeedback(undefined)}
        />
      )}
      {delivery?.state === "not_sent" && <CardProblem>Not sent. {delivery.reason}</CardProblem>}
      {delivery && feedback !== undefined && (
        <CardEffect>{`${botName} goes on with it and shows you the new result here.`}</CardEffect>
      )}

      <CardFooter>
        {changes.kind === "files" && feedback === undefined && (
          <CardQuietButton disabled={state.state === "offline"} onClick={onOpenChanges}>
            <span className="sr-only">View all changes: </span>
            <span className="tabular-nums">{fileCountLabel(changes.fileCount)} changed</span>
            <ChevronRight aria-hidden="true" className="size-3" />
          </CardQuietButton>
        )}
        {!line && !superseded && feedback === undefined && <CardWayOut place={place} />}
        {!line && !superseded && (
          <CardActions>
            {feedback === undefined ? (
              <>
                <CardButton
                  tone="second"
                  disabled={!ready}
                  onClick={onRequestChanges ?? (() => setFeedback(""))}
                >
                  Request changes{"\u2026"}
                </CardButton>
                <CardButton tone="main" shortcut="card" disabled={!ready} onClick={accept}>
                  {delivery?.state === "sending" ? "Accepting\u2026" : "Accept"}
                </CardButton>
              </>
            ) : (
              <>
                <CardButton
                  tone="plain"
                  disabled={delivery?.state === "sending"}
                  onClick={() => setFeedback(undefined)}
                >
                  Cancel
                </CardButton>
                <CardButton
                  tone="main"
                  shortcut="field"
                  disabled={!ready || !feedback.trim()}
                  onClick={requestChanges}
                >
                  {delivery?.state === "sending" ? "Sending\u2026" : "Request changes"}
                </CardButton>
              </>
            )}
          </CardActions>
        )}
      </CardFooter>
    </DecisionCardSurface>
  );

  if (!line) return card;
  return (
    <div data-slot="review-line" className="flex w-full max-w-170 flex-col gap-2">
      <SettledLineButton
        line={line}
        title={taskTitle}
        expanded={expanded}
        onToggle={() => setExpanded((open) => !open)}
      />
      {review.resultPlace && <ReviewResultLine place={review.resultPlace} />}
      {expanded && card}
    </div>
  );
}

/** The first read of a Review. The host shows it only after 300 ms, so a quick read does not flash. */
export function ReviewCardLoading({ onClose }: { readonly onClose?: (() => void) | undefined }) {
  return (
    <DecisionCardSurface aria-label="Review" aria-busy="true" place={onClose ? "needsYou" : "chat"}>
      {onClose && (
        <div className="-mb-7 flex justify-end">
          <CardClose onClose={onClose} />
        </div>
      )}
      <CardBones
        label="Loading the Review"
        bones={[
          "mt-2.5 h-3 w-[18%]",
          "mt-4 h-5 w-[46%]",
          "mt-3.5 h-3 w-[90%]",
          "mt-2.5 h-3 w-[62%]",
          "mt-6.5 h-3 w-[24%]",
          "mt-3 h-3.5 w-[76%]",
          "mt-3.5 h-3.5 w-[68%]",
          "mt-3.5 h-3.5 w-[72%]",
        ]}
      />
    </DecisionCardSurface>
  );
}

function Pictures({
  pictures,
  onOpen,
}: {
  readonly pictures: readonly ReviewPictureView[];
  readonly onOpen: ((id: string) => void) | undefined;
}) {
  return (
    <div role="group" aria-label="Pictures" className="mb-3.5 grid grid-cols-3 gap-3">
      {pictures.map(({ id, kind, label, thumbnailUrl }) => (
        <button
          key={id}
          type="button"
          aria-label={`Open ${label}`}
          onClick={() => onOpen?.(id)}
          className={cn(
            "flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-row border-0 bg-transparent p-0 text-left text-inherit",
            ROW_FOCUS,
          )}
        >
          <span className="relative block h-28 w-full overflow-hidden rounded-row bg-fill-regular">
            {thumbnailUrl && (
              <img src={thumbnailUrl} alt="" className="size-full object-cover object-top" />
            )}
            {kind === "recording" && (
              <span className="absolute top-2 right-2 grid size-6.5 place-items-center rounded-capsule bg-fill-primary text-fg-on-primary">
                <Play aria-hidden="true" className="size-3 fill-current" />
              </span>
            )}
          </span>
          <span className="truncate text-label text-fg-muted">{label}</span>
        </button>
      ))}
    </div>
  );
}
