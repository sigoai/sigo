import {
  acceptEffect,
  changedFileNames,
  checklistView,
  computerLabel,
  fileCountLabel,
  NO_CHECKLIST,
  noDiffText,
  offlineNotice,
  resultFolderText,
  reviewLine,
  unprovenMark,
  VERDICT_LABEL,
  verdictBasis,
  type ChecklistItemView,
  type ReviewAnswer,
  type ReviewPictureView,
  type ReviewView,
} from "@sigo/bots/contract";
import { ChevronRight, Play } from "lucide-react";
import { useState, type KeyboardEvent, type Ref } from "react";

import {
  CardActions,
  CardBlock,
  CardBones,
  CardButton,
  CardClose,
  CardEffect,
  CardFooter,
  CardHeader,
  CardMissing,
  CardNote,
  CardProblem,
  CardSmallButton,
  CardText,
  CardTitle,
  CardWayOut,
  DecisionCardSurface,
  isCardShortcut,
  SettledLineButton,
  VerdictMark,
  type DecisionCardPlace,
} from "./decision-card-parts.tsx";
import { copyText } from "./lib/clipboard.ts";
import { cn } from "./lib/utils.ts";
import { useCopied } from "./use-copied.ts";

export interface ReviewCardProps {
  readonly review: ReviewView;
  readonly botName: string;
  readonly place: DecisionCardPlace;
  readonly onAnswer: (answer: ReviewAnswer) => void;
  /** Opens the whole diff, which `ReviewChanges` shows. */
  readonly onOpenChanges: () => void;
  readonly onOpenPicture?: ((id: string) => void) | undefined;
  readonly onOpenPreview?: (() => void) | undefined;
  /** Leads to the revision that replaced this one. */
  readonly onShowNewer?: (() => void) | undefined;
  /** What opens because it needs you has the focus on its card (rule A16); the host puts it there. */
  readonly ref?: Ref<HTMLElement> | undefined;
}

const LABEL = "m-0 text-label font-medium text-fg-muted";
const ROW_FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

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
  ref,
}: ReviewCardProps) {
  /** What should change; undefined until `Request changes...` was pressed. */
  const [feedback, setFeedback] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const { review: state, revision, taskTitle, checklist } = review;
  const line = reviewLine(review);
  const delivery = state.state === "open" ? state.delivery : undefined;
  const ready = delivery !== undefined && delivery.state !== "sending";
  const superseded = state.state === "superseded" && line === undefined ? state : undefined;
  const name = `Review r${revision}`;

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
      aria-label={`${name}: ${taskTitle}`}
      data-slot="review-card"
      data-state={state.state}
      over={place.kind === "needsYou"}
      tabIndex={ready ? 0 : -1}
      onKeyDown={onKeyDown}
      className={superseded && "text-fg-muted"}
    >
      <CardHeader
        place={place}
        what={place.kind === "needsYou" ? `${name} \u00b7 ${computerLabel(place.computer)}` : name}
        waiting={review.waiting}
      />
      <CardTitle>{taskTitle}</CardTitle>
      <h4 className={cn(LABEL, "mt-1.5 mb-0.5")}>What the agent says</h4>
      <CardText raw>{review.agentSummary}</CardText>

      {superseded && (
        <CardBlock
          title={`Superseded by r${superseded.by}`}
          text={`${botName} has a newer result for this Task. This one can no longer be accepted.`}
        >
          {onShowNewer && (
            <CardSmallButton className="mt-2.5" onClick={onShowNewer}>
              Show r{superseded.by}
            </CardSmallButton>
          )}
        </CardBlock>
      )}
      {state.state === "offline" && <CardBlock {...offlineNotice(state, "accept it")} />}

      {!superseded && <Checklist items={checklist} onOpenPreview={onOpenPreview} />}
      {!superseded && review.pictures.length > 0 && (
        <Pictures pictures={review.pictures} onOpen={onOpenPicture} />
      )}
      <Changes
        changes={review.changes}
        offline={state.state === "offline"}
        onOpen={onOpenChanges}
      />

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
      {delivery && (
        <CardEffect>
          {feedback === undefined
            ? acceptEffect(checklist)
            : `${botName} goes on in the same terminal and brings you r${revision + 1}.`}
        </CardEffect>
      )}

      {!line && !superseded && (
        <CardFooter>
          <CardActions>
            {feedback === undefined ? (
              <>
                <CardButton tone="main" shortcut="card" disabled={!ready} onClick={accept}>
                  {delivery?.state === "sending" ? "Accepting\u2026" : "Accept"}
                </CardButton>
                <CardButton tone="second" disabled={!ready} onClick={() => setFeedback("")}>
                  Request changes{"\u2026"}
                </CardButton>
              </>
            ) : (
              <>
                <CardButton
                  tone="main"
                  shortcut="field"
                  disabled={!ready || !feedback.trim()}
                  onClick={requestChanges}
                >
                  {delivery?.state === "sending" ? "Sending\u2026" : "Request changes"}
                </CardButton>
                <CardButton
                  tone="plain"
                  disabled={delivery?.state === "sending"}
                  onClick={() => setFeedback(undefined)}
                >
                  Cancel
                </CardButton>
              </>
            )}
          </CardActions>
          {feedback === undefined && state.state === "open" && <CardWayOut place={place} />}
          {feedback === undefined && state.state === "offline" && place.kind === "needsYou" && (
            <CardWayOut place={place} />
          )}
        </CardFooter>
      )}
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
      {review.resultFolder && <ResultFolder folder={review.resultFolder} />}
      {expanded && card}
    </div>
  );
}

/** Where an accepted result is that is on no branch. A page cannot open a folder of the computer. */
function ResultFolder({ folder }: { readonly folder: string }) {
  const [copied, copy] = useCopied();
  return (
    <p className="m-0 flex items-center gap-3 text-fg-muted">
      <span className="min-w-0 flex-1 wrap-anywhere">{resultFolderText(folder)}</span>
      <CardSmallButton
        className="self-center"
        onClick={() => copy(() => copyText(folder, "Could not copy the path"))}
      >
        {copied ? "Copied" : "Copy path"}
      </CardSmallButton>
    </p>
  );
}

/** The first read of a Review. The host shows it only after 300 ms, so a quick read does not flash. */
export function ReviewCardLoading({ onClose }: { readonly onClose?: (() => void) | undefined }) {
  return (
    <DecisionCardSurface aria-label="Review" aria-busy="true" over={onClose !== undefined}>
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

function Checklist({
  items,
  onOpenPreview,
}: {
  readonly items: readonly ChecklistItemView[];
  readonly onOpenPreview: (() => void) | undefined;
}) {
  const [unfolded, setUnfolded] = useState(false);
  if (items.length === 0)
    return <p className="m-0 mt-4 text-body-lg leading-5.25 text-fg-muted">{NO_CHECKLIST}</p>;
  const { shown, folded, notMet } = checklistView(items);
  const mark = unprovenMark(items);
  return (
    <>
      {mark && (
        <p
          data-slot="review-unproven"
          className="m-0 mt-3.5 flex items-center gap-2 self-start rounded-capsule bg-fill-strong py-1.25 pr-3 pl-2 font-semibold text-fg"
        >
          <VerdictMark verdict={notMet > 0 ? "not_met" : "not_verified"} className="size-4" />
          {mark}
        </p>
      )}
      <h4 className={cn(LABEL, "mt-4.5 mb-0.5")}>What you asked for</h4>
      <ul className="m-0 flex list-none flex-col p-0">
        {[...shown, ...(unfolded ? folded : [])].map((item) => (
          <ChecklistRow key={item.id} item={item} onOpenPreview={onOpenPreview} />
        ))}
      </ul>
      {folded.length > 0 && !unfolded && (
        <button
          type="button"
          aria-expanded="false"
          onClick={() => setUnfolded(true)}
          className={cn(
            "ml-5 flex min-h-8 cursor-pointer items-center gap-1.5 self-start rounded-row border-0 bg-transparent px-2 text-body-lg leading-5.25 text-fg-muted hover:bg-fill-regular hover:text-fg",
            ROW_FOCUS,
          )}
        >
          {folded.length} more {folded.length === 1 ? "is" : "are"} met
          <ChevronRight aria-hidden="true" className="size-3" />
        </button>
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
    <li className="flex items-start gap-2.5 py-1.5 text-body-lg leading-5.25">
      <VerdictMark verdict={item.verdict} className="mt-px size-4.5" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("wrap-anywhere", !met && "font-semibold")}>{item.text}</span>
        <span className="text-body leading-5 wrap-anywhere text-fg-muted">
          {verdictBasis(item)}
        </span>
        {item.verdict === "not_verified" && item.inPreview && onOpenPreview && (
          <CardSmallButton className="mt-2.5" onClick={onOpenPreview}>
            Open preview
          </CardSmallButton>
        )}
      </span>
      <span className={cn("mt-0.5 flex-none text-label", met ? "text-fg-subtle" : "font-semibold")}>
        {VERDICT_LABEL[item.verdict]}
      </span>
    </li>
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
    <div role="group" aria-label="Pictures" className="mt-3.5 grid grid-cols-3 gap-3">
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

function Changes({
  changes,
  offline,
  onOpen,
}: {
  readonly changes: ReviewView["changes"];
  readonly offline: boolean;
  readonly onOpen: () => void;
}) {
  if (changes.kind !== "files")
    return (
      <p className="m-0 mt-4 text-body-lg leading-5.25 wrap-anywhere text-fg-muted">
        {noDiffText(changes)}
      </p>
    );
  const names = offline ? "Shown when it is back" : changedFileNames(changes);
  const row = (
    <button
      type="button"
      disabled={offline}
      onClick={onOpen}
      className={cn(
        "-mx-2.5 mt-2.5 box-border flex min-h-13 cursor-pointer items-center gap-3 rounded-row border-0 bg-transparent px-2.5 py-1.5 text-left text-body-lg leading-5.25 text-inherit tabular-nums enabled:hover:bg-fill-regular disabled:cursor-default",
        ROW_FOCUS,
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span>
          <span className="sr-only">View all changes: </span>
          {fileCountLabel(changes.fileCount)}{" "}
          <span className="text-fg-diff-added">+{changes.added}</span>{" "}
          <span className="text-fg-diff-removed">
            {"\u2212"}
            {changes.removed}
          </span>
        </span>
        {names && <span className="truncate text-body leading-5 text-fg-muted">{names}</span>}
      </span>
      <ChevronRight aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
    </button>
  );
  return (
    <>
      {row}
      {changes.note && <p className="m-0 mt-1 wrap-anywhere text-fg-muted">{changes.note}</p>}
      {changes.missing && <CardMissing lines={changes.missing} />}
    </>
  );
}
