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
  CardFooter,
  CardHeader,
  CardNote,
  CardProblem,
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
      ? [words.about, computerLabel(place.computer)].filter(Boolean).join(" \u00b7 ")
      : words.about;

  const card = (
    <DecisionCardSurface
      ref={ref}
      aria-label={`Question, failed: ${title}`}
      data-slot="failed-question-card"
      data-cause={cause.kind}
      data-state={state.state}
      over={place.kind === "needsYou"}
      tabIndex={-1}
    >
      <CardHeader
        place={place}
        mark={<span className="flex-none text-label font-semibold text-danger">Failed</span>}
        what={about}
        waiting={waiting}
      />
      <CardTitle>{title}</CardTitle>
      <DecisionOrigin origin={origin} onOpenOutside={onOpenOutside} />
      <CardText>{canceling?.text ?? words.text}</CardText>
      {!canceling && words.said && (
        <pre
          aria-label={words.said.label}
          role="group"
          className="m-0 mt-3 max-h-60 overflow-auto rounded-row bg-surface-terminal px-3 py-2.25 font-mono text-label leading-4.5 wrap-anywhere whitespace-pre-wrap text-fg-terminal ring-[0.5px] ring-line-hair"
        >
          {words.said.text}
        </pre>
      )}
      {!canceling && words.message && (
        <p
          role="group"
          aria-label="Your message"
          className="m-0 mt-3 self-start rounded-card bg-fill-regular px-3.5 py-2 text-body-lg leading-5.25 wrap-anywhere whitespace-pre-wrap"
        >
          {words.message}
        </p>
      )}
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
          <CardActions>
            {step.step === "choosing" &&
              words.steps.map((next, index) => (
                <CardButton
                  key={next.kind}
                  tone={index === 0 ? "main" : "second"}
                  disabled={!ready}
                  onClick={() => choose(next)}
                >
                  {next.label}
                </CardButton>
              ))}
            {step.step === "telling" && (
              <>
                <CardButton
                  tone="main"
                  shortcut="field"
                  disabled={!ready || !step.text.trim()}
                  onClick={tell}
                >
                  {delivery?.state === "sending" ? "Sending\u2026" : "Send"}
                </CardButton>
                <CardButton tone="plain" onClick={() => setStep(CHOOSING)}>
                  Cancel
                </CardButton>
              </>
            )}
            {canceling && (
              <>
                <CardButton
                  tone="danger"
                  disabled={!ready}
                  onClick={() => onAnswer({ kind: "cancel_task" })}
                >
                  {canceling.confirm}
                </CardButton>
                <CardButton tone="plain" onClick={() => setStep(CHOOSING)}>
                  {canceling.keep}
                </CardButton>
              </>
            )}
          </CardActions>
          {step.step === "choosing" && <CardWayOut place={place} />}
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
