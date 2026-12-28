import {
  cancelTaskWords,
  computerLabel,
  failureLine,
  failureWords,
  offlineNotice,
  type FailedQuestionView,
  type FailureAnswer,
  type FailureStep,
} from "@sigo/bots/contract";
import { useState, type Ref } from "react";

import {
  CardActions,
  CardBlock,
  CardButton,
  CardCode,
  CardFooter,
  CardHeader,
  CardNote,
  CardProblem,
  CardQuietButton,
  CardText,
  CardTitle,
  CardWayOut,
  DecisionCardSurface,
  SettledLineButton,
  type DecisionCardPlace,
} from "./decision-card-parts.tsx";
import { DecisionOrigin, type DecisionOriginProps } from "./decision-origin.tsx";

export interface FailedQuestionCardProps {
  readonly question: FailedQuestionView;
  readonly botName: string;
  readonly origin?: DecisionOriginProps["origin"];
  readonly onOpenOutside?: DecisionOriginProps["onOpenOutside"];
  readonly place: DecisionCardPlace;
  readonly onAnswer: (answer: FailureAnswer) => void;
  readonly ref?: Ref<HTMLElement> | undefined;
}

/** What the person pressed that is not an answer yet. */
type Step =
  | { readonly step: "choosing" }
  | { readonly step: "telling"; readonly text: string }
  | { readonly step: "canceling" };

const CHOOSING: Step = { step: "choosing" };

/** A failure that needs its owner: a Question in the error style, with the next steps (rule A22). */
export function FailedQuestionCard({
  question,
  botName,
  origin,
  onOpenOutside,
  place,
  onAnswer,
  ref,
}: FailedQuestionCardProps) {
  const [step, setStep] = useState<Step>(CHOOSING);
  const [expanded, setExpanded] = useState(false);
  const { cause, state, waiting } = question;
  const words = failureWords(cause, botName);
  const line = failureLine(question, botName);
  const delivery = state.state === "open" ? state.delivery : undefined;
  const ready = delivery !== undefined && delivery.state !== "sending";
  const canceling = step.step === "canceling" && !line ? cancelTaskWords(botName) : undefined;
  const title = canceling?.title ?? words.title;

  function choose({ kind }: FailureStep) {
    if (!ready) return;
    if (kind === "tell") setStep({ step: "telling", text: "" });
    else if (kind === "cancel_task") setStep({ step: "canceling" });
    else onAnswer({ kind });
  }

  function tell() {
    const text = step.step === "telling" ? step.text.trim() : "";
    if (ready && text) onAnswer({ kind: "tell", text });
  }

  const about =
    place.kind === "needsYou"
      ? `${words.about} \u00b7 ${computerLabel(place.computer)}`
      : words.about;
  const bottom = place.kind === "bottom";
  // At the bottom of the conversation the words go in the message field, and giving the Task up stays quiet.
  const steps = bottom ? words.steps.filter(({ kind }) => kind === "restart") : words.steps;
  const giveUp = bottom && words.steps.find(({ kind }) => kind === "cancel_task");
  // The words of a program are on the page of the Task. Those of an agent that gave up say why.
  const said = bottom && cause.kind !== "gave_up" ? undefined : words.said;

  const card = (
    <DecisionCardSurface
      ref={ref}
      aria-label={`Question, failed: ${title}`}
      data-slot="failed-question-card"
      data-cause={cause.kind}
      data-state={state.state}
      place={place.kind}
      tabIndex={-1}
    >
      <CardHeader
        place={place}
        mark={
          place.kind === "needsYou" && (
            <span className="flex-none text-label font-semibold text-danger">Failed</span>
          )
        }
        what={about}
        waiting={waiting}
      />
      <CardTitle>{title}</CardTitle>
      <DecisionOrigin origin={origin} onOpenOutside={onOpenOutside} />
      <CardText>{canceling?.text ?? words.text}</CardText>
      {!canceling && said && <CardCode label={said.label}>{said.text}</CardCode>}
      {state.state === "offline" && <CardBlock {...offlineNotice(state, "answer")} />}
      {step.step === "telling" && !line && (
        <CardNote
          label={words.ask}
          value={step.text}
          readOnly={!ready}
          onChange={(text) => setStep({ step: "telling", text })}
          onSend={tell}
          onCancel={() => setStep(CHOOSING)}
        />
      )}
      {delivery?.state === "not_sent" && <CardProblem>Not sent. {delivery.reason}</CardProblem>}

      {!line && (
        <CardFooter>
          {step.step === "choosing" && <CardWayOut place={place} />}
          {step.step === "choosing" && giveUp && (
            <CardQuietButton disabled={!ready} onClick={() => choose(giveUp)}>
              {giveUp.label}
            </CardQuietButton>
          )}
          <CardActions>
            {step.step === "choosing" &&
              steps.toReversed().map((next) => (
                <CardButton
                  key={next.kind}
                  tone={next === steps[0] ? "main" : "second"}
                  disabled={!ready}
                  onClick={() => choose(next)}
                >
                  {next.label}
                </CardButton>
              ))}
            {step.step === "telling" && (
              <>
                <CardButton tone="plain" onClick={() => setStep(CHOOSING)}>
                  Cancel
                </CardButton>
                <CardButton
                  tone="main"
                  shortcut="field"
                  disabled={!ready || !step.text.trim()}
                  onClick={tell}
                >
                  {delivery?.state === "sending" ? "Sending\u2026" : "Send"}
                </CardButton>
              </>
            )}
            {canceling && (
              <>
                <CardButton tone="plain" onClick={() => setStep(CHOOSING)}>
                  {canceling.keep}
                </CardButton>
                <CardButton
                  tone="danger"
                  disabled={!ready}
                  onClick={() => onAnswer({ kind: "cancel_task" })}
                >
                  {canceling.confirm}
                </CardButton>
              </>
            )}
          </CardActions>
        </CardFooter>
      )}
    </DecisionCardSurface>
  );

  if (!line) return card;
  return (
    <div data-slot="failed-question-line" className="flex w-full max-w-170 flex-col gap-2">
      <SettledLineButton
        line={line}
        title={words.title}
        expanded={expanded}
        onToggle={() => setExpanded((open) => !open)}
      />
      {expanded && card}
    </div>
  );
}
