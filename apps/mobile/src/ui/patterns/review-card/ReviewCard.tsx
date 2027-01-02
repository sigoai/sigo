import {
  checkedCount,
  computerLabel,
  COPY_RESULT_PLACE,
  fileCountLabel,
  noDiffText,
  offlineNotice,
  reviewLine,
  type ResultPlace,
  type ReviewAnswer,
  type ReviewPictureView,
  type ReviewView,
} from "@sigo/bots/contract";
import { useState } from "react";
import { Image, Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { useCopy } from "../../infra/use-copy/useCopy.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Skeleton } from "../../primitives/skeleton/Skeleton.tsx";
import { DecisionOrigin, type DecisionOriginProps } from "../bot-decision-card/DecisionOrigin.tsx";
import { CardDone } from "./CardDone.tsx";
import {
  CardActions,
  CardBlock,
  CardButton,
  CardEffect,
  CardHeader,
  CardMissing,
  CardNote,
  CardProblem,
  CardScroll,
  CardSmallButton,
  CardSurface,
  CardText,
  CardTitle,
  CardWaysOut,
  SettledLineButton,
  type DecisionCardPlace,
} from "./cardParts.tsx";
import { ReviewChecklist } from "./ReviewChecklist.tsx";

export interface ReviewCardProps {
  readonly review: ReviewView;
  readonly botName: string;
  readonly origin?: DecisionOriginProps["origin"];
  readonly onOpenOutside?: DecisionOriginProps["onOpenOutside"];
  readonly place: DecisionCardPlace;
  readonly onAnswer: (answer: ReviewAnswer) => void;
  /** Opens the page with the whole diff, which `ReviewChanges` shows. */
  readonly onOpenChanges: () => void;
  readonly onOpenPicture?: ((id: string) => void) | undefined;
  readonly onOpenPreview?: (() => void) | undefined;
  /** In a conversation the message field takes what should change. Without it the card has a field of its own. */
  readonly onRequestChanges?: (() => void) | undefined;
  /** Leads to the revision that replaced this one. */
  readonly onShowNewer?: (() => void) | undefined;
}

/**
 * One Delivery revision of a Local Task, put before its owner (design decision 0208, rules A20 to A23). While it waits in a
 * conversation it stands in the card at the bottom, and there it also shows for a moment that it was accepted (0279).
 */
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
}: ReviewCardProps) {
  /** What should change; undefined until `Request changes...` was pressed. */
  const [feedback, setFeedback] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const { review: state, taskTitle, checklist, changes } = review;
  const bottom = place.kind === "bottom";
  const accepted = bottom && state.state === "accepted";
  const line = accepted ? undefined : reviewLine(review);
  const delivery = state.state === "open" ? state.delivery : undefined;
  const sending = delivery?.state === "sending";
  const ready = delivery !== undefined && !sending;
  const offline = state.state === "offline";
  const superseded = state.state === "superseded" && line === undefined;
  // At the bottom the checklist says it itself, in the line of what is met.
  const count = superseded || bottom ? undefined : checkedCount(checklist);
  const away = place.kind === "home";

  function requestChanges() {
    const text = feedback?.trim();
    if (ready && text) onAnswer({ kind: "request_changes", feedback: text });
  }

  const answers = bottom ? (
    <BottomAnswers
      sending={delivery?.state === "sending" ? delivery.answer : undefined}
      accepted={accepted}
      disabled={!ready}
      onAccept={() => onAnswer({ kind: "accept" })}
      onRequestChanges={onRequestChanges}
    />
  ) : (
    <CardActions>
      <CardButton tone="primary" disabled={!ready} onPress={() => onAnswer({ kind: "accept" })}>
        {sending ? "Accepting\u2026" : "Accept"}
      </CardButton>
      <CardButton
        tone="secondary"
        disabled={!ready}
        onPress={onRequestChanges ?? (() => setFeedback(""))}
      >
        {"Request changes\u2026"}
      </CardButton>
    </CardActions>
  );

  const card = (
    <CardSurface label={`Review: ${taskTitle}`} place={place.kind} testID="review-card">
      <CardScroll>
        <CardHeader
          place={place}
          what={away ? `Review \u00b7 ${computerLabel(place.computer)}` : undefined}
          waiting={review.waiting}
        />
        {!superseded && review.pictures.length > 0 && (
          <Pictures pictures={review.pictures} onOpen={onOpenPicture} />
        )}
        <CardTitle>{taskTitle}</CardTitle>
        {count && <Text className="mt-0.5 text-body tabular-nums text-fg-muted">{count}</Text>}
        <DecisionOrigin origin={origin} onOpenOutside={onOpenOutside} />
        {/* In the conversation the Bot has just said it, unless the card would say nothing at all. */}
        {away && review.conclusion !== undefined && <CardText>{review.conclusion}</CardText>}
        {!review.conclusion && (away || checklist.length === 0) && review.agentSummary !== "" && (
          <CardText>{`The agent says: ${review.agentSummary}`}</CardText>
        )}

        {superseded && (
          <CardBlock title="There is a newer result" text="This one can no longer be accepted.">
            {onShowNewer && <CardSmallButton onPress={onShowNewer}>Show it</CardSmallButton>}
          </CardBlock>
        )}
        {offline && <CardBlock {...offlineNotice(state, "accept it")} />}
        {!superseded && (
          <ReviewChecklist items={checklist} foldsMet={bottom} onOpenPreview={onOpenPreview} />
        )}
        {changes.kind !== "files" && !superseded && (
          <Text className="mt-4 text-callout text-fg-muted">{noDiffText(changes)}</Text>
        )}
        {changes.kind === "files" && changes.note !== undefined && (
          <Text className="mt-1 text-body text-fg-muted">{changes.note}</Text>
        )}
        {changes.kind === "files" && changes.missing && <CardMissing lines={changes.missing} />}
        {changes.kind === "files" && bottom && !superseded && (
          <Changes bottom count={changes.fileCount} disabled={offline} onOpen={onOpenChanges} />
        )}
      </CardScroll>

      {feedback !== undefined && !line && (
        <CardNote
          label="What should change?"
          value={feedback}
          editable={ready}
          onChange={setFeedback}
        />
      )}
      {delivery?.state === "not_sent" && (
        <CardProblem>{`Not sent. ${delivery.reason}`}</CardProblem>
      )}
      {delivery && feedback !== undefined && (
        <CardEffect>{`${botName} goes on with it and shows you the new result here.`}</CardEffect>
      )}

      {!line && !superseded && feedback === undefined && answers}
      {!line && !superseded && feedback !== undefined && (
        <CardActions>
          <CardButton tone="primary" disabled={!ready || !feedback.trim()} onPress={requestChanges}>
            {sending ? "Sending\u2026" : "Request changes"}
          </CardButton>
          <CardButton tone="ghost" disabled={sending} onPress={() => setFeedback(undefined)}>
            Cancel
          </CardButton>
        </CardActions>
      )}
      {changes.kind === "files" && !bottom && feedback === undefined && (
        <Changes count={changes.fileCount} disabled={offline} onOpen={onOpenChanges} />
      )}
      {!line && !superseded && feedback === undefined && <CardWaysOut place={place} />}
    </CardSurface>
  );

  if (!line) return card;
  return (
    <View className="gap-2">
      <SettledLineButton
        line={line}
        title={taskTitle}
        expanded={expanded}
        onToggle={() => setExpanded((open) => !open)}
      />
      {review.resultPlace && <ResultLine place={review.resultPlace} />}
      {expanded && card}
    </View>
  );
}

/** Beside each other. From the press on only the one that was pressed is there. */
function BottomAnswers({
  sending,
  accepted,
  disabled,
  onAccept,
  onRequestChanges,
}: {
  readonly sending: ReviewAnswer["kind"] | undefined;
  readonly accepted: boolean;
  readonly disabled: boolean;
  readonly onAccept: () => void;
  readonly onRequestChanges: (() => void) | undefined;
}) {
  if (accepted) return <CardDone>Accepted</CardDone>;
  return (
    <CardActions row="words">
      {sending !== "request_changes" && (
        <CardButton tone="primary" disabled={disabled} testID="review-accept" onPress={onAccept}>
          {sending ? "Accepting\u2026" : "Accept"}
        </CardButton>
      )}
      {sending !== "accept" && onRequestChanges && (
        <CardButton
          tone="secondary"
          disabled={disabled}
          testID="review-request-changes"
          onPress={onRequestChanges}
        >
          {sending ? "Sending\u2026" : "Request changes\u2026"}
        </CardButton>
      )}
    </CardActions>
  );
}

/** Where an accepted result is. Its folder and its branch are on the computer, not on the phone. */
function ResultLine({ place: { text, copy: target } }: { readonly place: ResultPlace }) {
  const { copy, isCopied, error } = useCopy();
  return (
    <View>
      <Text className="text-body text-fg-muted">{text}</Text>
      {target && (
        <CardSmallButton onPress={() => copy(target.value)}>
          {isCopied(target.value)
            ? "Copied"
            : error === target.value
              ? "Could not copy"
              : COPY_RESULT_PLACE[target.what]}
        </CardSmallButton>
      )}
    </View>
  );
}

/** The first read of a Review. The host shows it only after 300 ms, so a quick read does not flash. */
export function ReviewCardLoading() {
  return (
    <CardSurface label="Loading the Review" testID="review-card-loading">
      <View className="gap-3.5 py-2">
        <Skeleton className="h-3.5 w-1/5" />
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-3.5 w-11/12" />
        <Skeleton className="h-3.5 w-3/5" />
        <Skeleton className="mt-3 h-3.5 w-1/4" />
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-2/3" />
      </View>
    </CardSurface>
  );
}

function Pictures({
  pictures,
  onOpen,
}: {
  readonly pictures: readonly ReviewPictureView[];
  readonly onOpen: ((id: string) => void) | undefined;
}) {
  const colors = useThemeColors();
  return (
    <View className="mb-4 flex-row gap-2">
      {pictures.map(({ id, kind, label, thumbnailUrl }) => (
        <Pressable
          key={id}
          accessibilityRole="button"
          accessibilityLabel={`Open ${label}`}
          onPress={() => onOpen?.(id)}
          className="min-w-0 flex-1 gap-1.5"
        >
          <View className="h-[112px] items-end overflow-hidden rounded-[12px] bg-fill-regular">
            {thumbnailUrl && (
              <Image
                accessible={false}
                source={{ uri: thumbnailUrl }}
                className="absolute inset-0"
                resizeMode="cover"
              />
            )}
            {kind === "recording" && (
              <View className="m-2 size-[26px] items-center justify-center rounded-full bg-fill-primary">
                <Icon accessible={false} name="play" size={12} color={colors.fgOnPrimary} />
              </View>
            )}
          </View>
          <Text numberOfLines={1} className="text-label text-fg-muted">
            {label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** The way to the whole diff: under the answers, or a line under the checklist (`bottom`). */
function Changes({
  bottom = false,
  count,
  disabled,
  onOpen,
}: {
  readonly bottom?: boolean;
  readonly count: number;
  readonly disabled: boolean;
  readonly onOpen: () => void;
}) {
  const colors = useThemeColors();
  const words = `${fileCountLabel(count)} changed`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`View all changes: ${words}`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onOpen}
      className={`flex-row items-center active:opacity-70 ${bottom ? "min-h-[48px] gap-3 self-start" : "-mb-2 mt-1 min-h-[48px] gap-1.5 self-center px-2.5"}`}
    >
      {bottom && (
        <Icon accessible={false} name="document-outline" size={18} color={colors.fgMuted} />
      )}
      <Text
        className={`text-callout ${bottom ? "" : "font-medium"} tabular-nums ${disabled ? "text-fg-disabled" : "text-fg-muted"}`}
      >
        {words}
      </Text>
      <Icon accessible={false} name="chevron-forward" size={12} color={colors.fgSubtle} />
    </Pressable>
  );
}
