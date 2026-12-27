import {
  acceptEffect,
  changedFileNames,
  checklistView,
  computerLabel,
  COPY_RESULT_PLACE,
  fileCountLabel,
  NO_CHECKLIST,
  noDiffText,
  offlineNotice,
  reviewLine,
  unprovenMark,
  VERDICT_LABEL,
  verdictBasis,
  type ChecklistItemView,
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
import {
  CardActions,
  CardBlock,
  CardButton,
  CardEffect,
  CardHeader,
  CardLabel,
  CardMissing,
  CardNote,
  CardProblem,
  CardSmallButton,
  CardSurface,
  CardText,
  CardTitle,
  CardWaysOut,
  LineCounts,
  SettledLineButton,
  VerdictMark,
  type DecisionCardPlace,
} from "./cardParts.tsx";

export interface ReviewCardProps {
  readonly review: ReviewView;
  readonly botName: string;
  readonly place: DecisionCardPlace;
  readonly onAnswer: (answer: ReviewAnswer) => void;
  /** Opens the page with the whole diff, which `ReviewChanges` shows. */
  readonly onOpenChanges: () => void;
  readonly onOpenPicture?: ((id: string) => void) | undefined;
  readonly onOpenPreview?: (() => void) | undefined;
  /** Leads to the revision that replaced this one. */
  readonly onShowNewer?: (() => void) | undefined;
}

/** One Delivery revision of a Local Task, put before its owner (design decision 0208, rules A20 to A23). */
export function ReviewCard({
  review,
  botName,
  place,
  onAnswer,
  onOpenChanges,
  onOpenPicture,
  onOpenPreview,
  onShowNewer,
}: ReviewCardProps) {
  /** What should change; undefined until `Request changes...` was pressed. */
  const [feedback, setFeedback] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const { review: state, revision, taskTitle, checklist } = review;
  const line = reviewLine(review);
  const delivery = state.state === "open" ? state.delivery : undefined;
  const sending = delivery?.state === "sending";
  const ready = delivery !== undefined && !sending;
  const offline = state.state === "offline";
  const superseded = state.state === "superseded" && line === undefined ? state : undefined;
  const name = `Review r${revision}`;

  function requestChanges() {
    const text = feedback?.trim();
    if (ready && text) onAnswer({ kind: "request_changes", feedback: text });
  }

  const card = (
    <CardSurface label={`${name}: ${taskTitle}`} testID="review-card">
      <CardHeader
        place={place}
        what={place.kind === "home" ? `${name} \u00b7 ${computerLabel(place.computer)}` : name}
        waiting={review.waiting}
      />
      <CardTitle>{taskTitle}</CardTitle>
      <Text className="mb-0.5 mt-1.5 text-label font-medium text-fg-muted">
        What the agent says
      </Text>
      <CardText>{review.agentSummary}</CardText>

      {superseded && (
        <CardBlock
          title={`Superseded by r${superseded.by}`}
          text={`${botName} has a newer result for this Task. This one can no longer be accepted.`}
        >
          {onShowNewer && (
            <CardSmallButton onPress={onShowNewer}>{`Show r${superseded.by}`}</CardSmallButton>
          )}
        </CardBlock>
      )}
      {offline && <CardBlock {...offlineNotice(state, "accept it")} />}
      {!superseded && <Checklist items={checklist} onOpenPreview={onOpenPreview} />}
      {!superseded && review.pictures.length > 0 && (
        <Pictures pictures={review.pictures} onOpen={onOpenPicture} />
      )}
      <Changes changes={review.changes} offline={offline} onOpen={onOpenChanges} />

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
      {delivery && (
        <CardEffect>
          {feedback === undefined
            ? acceptEffect(checklist)
            : `${botName} goes on in the same terminal and brings you r${revision + 1}.`}
        </CardEffect>
      )}

      {!line && !superseded && feedback === undefined && (
        <>
          <CardActions>
            <CardButton
              tone="primary"
              disabled={!ready}
              onPress={() => onAnswer({ kind: "accept" })}
            >
              {sending ? "Accepting\u2026" : "Accept"}
            </CardButton>
            <CardButton tone="secondary" disabled={!ready} onPress={() => setFeedback("")}>
              {"Request changes\u2026"}
            </CardButton>
          </CardActions>
          <CardWaysOut place={place} offline={offline} />
        </>
      )}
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

function Checklist({
  items,
  onOpenPreview,
}: {
  readonly items: readonly ChecklistItemView[];
  readonly onOpenPreview: (() => void) | undefined;
}) {
  const colors = useThemeColors();
  const [unfolded, setUnfolded] = useState(false);
  if (items.length === 0)
    return <Text className="mt-4 text-callout text-fg-muted">{NO_CHECKLIST}</Text>;
  const { shown, folded, notMet } = checklistView(items);
  const mark = unprovenMark(items);
  return (
    <>
      {mark && (
        <View className="mt-3.5 flex-row items-center gap-2 self-start rounded-full bg-fill-strong py-1.5 pl-2 pr-3">
          <VerdictMark verdict={notMet > 0 ? "not_met" : "not_verified"} size={16} />
          <Text className="text-body font-semibold text-fg">{mark}</Text>
        </View>
      )}
      <CardLabel>What you asked for</CardLabel>
      {[...shown, ...(unfolded ? folded : [])].map((item) => (
        <ChecklistRow key={item.id} item={item} onOpenPreview={onOpenPreview} />
      ))}
      {folded.length > 0 && !unfolded && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: false }}
          onPress={() => setUnfolded(true)}
          className="ml-[28px] min-h-[44px] flex-row items-center gap-1.5 self-start"
        >
          <Text className="text-callout text-fg-muted">
            {`${folded.length} more ${folded.length === 1 ? "is" : "are"} met`}
          </Text>
          <Icon accessible={false} name="chevron-forward" size={12} color={colors.fgSubtle} />
        </Pressable>
      )}
    </>
  );
}

function ChecklistRow({
  item,
  onOpenPreview,
}: {
  readonly item: ChecklistItemView;
  readonly onOpenPreview: (() => void) | undefined;
}) {
  const met = item.verdict === "met";
  return (
    <View className="flex-row items-start gap-2.5 py-2">
      <View className="mt-0.5">
        <VerdictMark verdict={item.verdict} size={18} />
      </View>
      <View className="min-w-0 flex-1">
        <Text className={`text-callout text-fg ${met ? "" : "font-semibold"}`}>{item.text}</Text>
        <Text className="text-body text-fg-muted">{verdictBasis(item)}</Text>
        {item.verdict === "not_verified" && item.inPreview && onOpenPreview && (
          <CardSmallButton onPress={onOpenPreview}>Open preview</CardSmallButton>
        )}
      </View>
      <Text className={`mt-0.5 text-label ${met ? "text-fg-muted" : "font-semibold text-fg"}`}>
        {VERDICT_LABEL[item.verdict]}
      </Text>
    </View>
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
    <View className="mt-3.5 flex-row gap-2">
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

function Changes({
  changes,
  offline,
  onOpen,
}: {
  readonly changes: ReviewView["changes"];
  readonly offline: boolean;
  readonly onOpen: () => void;
}) {
  const colors = useThemeColors();
  if (changes.kind !== "files")
    return <Text className="mt-4 text-callout text-fg-muted">{noDiffText(changes)}</Text>;
  const names = offline ? "Shown when it is back" : changedFileNames(changes);
  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="View all changes"
      accessibilityState={{ disabled: offline }}
      disabled={offline}
      onPress={onOpen}
      className="mt-2.5 min-h-[60px] flex-row items-center gap-3 py-2"
    >
      <View className="min-w-0 flex-1">
        <View className="flex-row items-center gap-1.5">
          <Text className="text-callout text-fg">{fileCountLabel(changes.fileCount)}</Text>
          <LineCounts added={changes.added} removed={changes.removed} />
        </View>
        {names !== undefined && (
          <Text numberOfLines={1} className="text-body text-fg-muted">
            {names}
          </Text>
        )}
      </View>
      <Icon accessible={false} name="chevron-forward" size={14} color={colors.fgSubtle} />
    </Pressable>
  );
  return (
    <>
      {row}
      {changes.note !== undefined && (
        <Text className="mt-1 text-body text-fg-muted">{changes.note}</Text>
      )}
      {changes.missing && <CardMissing lines={changes.missing} />}
    </>
  );
}
