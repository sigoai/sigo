import {
  computerLabel,
  leftoverWords,
  offlineNotice,
  type LeftoverAnswer,
  type LeftoverChangesView,
} from "@sigo/bots/contract";
import { useState, type Ref } from "react";

import {
  CardActions,
  CardBlock,
  CardButton,
  CardFooter,
  CardHeader,
  CardMissing,
  CardProblem,
  CardText,
  CardWayOut,
  DecisionCardSurface,
  type DecisionCardPlace,
} from "./decision-card-parts.tsx";

/** After Accept, when the Worktree holds more than what was accepted. Nothing is deleted without an answer. */
export function LeftoverChangesCard({
  leftover,
  place,
  onAnswer,
  ref,
}: {
  readonly leftover: LeftoverChangesView;
  readonly place: DecisionCardPlace;
  readonly onAnswer: (answer: LeftoverAnswer) => void;
  readonly ref?: Ref<HTMLElement> | undefined;
}) {
  const [asking, setAsking] = useState(false);
  const { canDiscard, directory, files, missing, revision, state } = leftover;
  const words = leftoverWords(leftover);
  const delivery = state.state === "open" ? state.delivery : undefined;
  const ready = delivery !== undefined && delivery.state !== "sending";
  return (
    <DecisionCardSurface
      ref={ref}
      over={place.kind === "needsYou"}
      aria-label={`Changes after r${revision}`}
      data-slot="leftover-changes-card"
      tabIndex={-1}
    >
      {place.kind === "needsYou" && (
        <div className="mb-2">
          <CardHeader place={place} what={computerLabel(place.computer)} waiting="" />
        </div>
      )}
      <h3 className="m-0 mb-1 text-title leading-6 font-semibold text-pretty">
        {asking ? words.discardTitle : words.title}
      </h3>
      <CardText>{asking ? words.discardText : words.text}</CardText>
      {!canDiscard && (
        <p className="m-0 mt-2 font-mono text-label wrap-anywhere text-fg-muted">{directory}</p>
      )}
      {files.length > 0 && (
        <ul
          aria-label={`Files that changed after r${revision}`}
          className="m-0 mt-3 max-h-60 list-none overflow-auto p-0"
        >
          {files.map(({ path, lines }) => (
            <li key={path} className="flex gap-3 py-0.75 tabular-nums">
              <span className="min-w-0 flex-1 wrap-anywhere">{path}</span>
              {lines ? (
                <span className="flex-none">
                  <span className="text-fg-diff-added">+{lines.added}</span>{" "}
                  <span className="text-fg-diff-removed">
                    {"\u2212"}
                    {lines.removed}
                  </span>
                </span>
              ) : (
                <span className="flex-none text-fg-subtle">Not text</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {missing.length > 0 && <CardMissing lines={missing} />}
      {state.state === "offline" && <CardBlock {...offlineNotice(state, "decide")} />}
      {delivery?.state === "not_sent" && <CardProblem>Not sent. {delivery.reason}</CardProblem>}
      <CardFooter>
        <CardActions>
          {asking ? (
            <>
              <CardButton
                tone="danger"
                disabled={!ready}
                onClick={() => onAnswer({ kind: "discard" })}
              >
                Discard changes
              </CardButton>
              <CardButton tone="plain" onClick={() => setAsking(false)}>
                Cancel
              </CardButton>
            </>
          ) : (
            <>
              <CardButton
                tone="main"
                disabled={!ready}
                onClick={() => onAnswer({ kind: "follow_up" })}
              >
                Open follow-up Task
              </CardButton>
              {canDiscard && (
                <CardButton tone="second" disabled={!ready} onClick={() => setAsking(true)}>
                  Discard changes{"\u2026"}
                </CardButton>
              )}
            </>
          )}
        </CardActions>
        {!asking && place.kind === "needsYou" && <CardWayOut place={place} />}
      </CardFooter>
    </DecisionCardSurface>
  );
}
