import {
  computerLabel,
  offlineNotice,
  ownWords,
  requestExplanation,
  requestLine,
  requestOptions,
  requestText,
  requestTitle,
  sendWord,
  type AgentRequestReply,
  type AgentRequestView,
} from "@sigo/bots/contract";
import { useRequestSteps, useTextReading, type RequestSteps } from "@sigo/bots/headless";
import { ChevronLeft, ShieldAlert } from "lucide-react";
import {
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from "react";

import { ApprovalText } from "./approval-text.tsx";
import { CardReading, CardReadOn } from "./card-reading.tsx";
import { isCardShortcut } from "./decision-card-marks.tsx";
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
import { KEYS_WAIT_MS, RequestOptions } from "./request-card.tsx";

export interface AgentRequestCardProps {
  readonly request: AgentRequestView;
  readonly origin?: DecisionOriginProps["origin"];
  readonly onOpenOutside?: DecisionOriginProps["onOpenOutside"];
  readonly place: DecisionCardPlace;
  /** Held by the message field below, which takes the words. Without it the card has a field of its own. */
  readonly steps?: RequestSteps | undefined;
  /** False while a message is being written: a digit belongs to it. */
  readonly keys?: boolean | undefined;
  readonly onAnswer: (reply: AgentRequestReply) => void;
  readonly ref?: Ref<HTMLElement> | undefined;
}

/** What an agent of a Bot asks its owner, because the Bot did not answer it (rules A19 and A24). */
export function AgentRequestCard({
  request,
  origin,
  onOpenOutside,
  place,
  steps,
  keys = true,
  onAnswer,
  ref,
}: AgentRequestCardProps) {
  const { ask, state, waiting, taskTitle, about, guardrail } = request;
  const questions = ask.kind === "questions" ? ask.questions : [];
  // The host shows each request in a card of its own, so there is only one here.
  const ownSteps = useRequestSteps("", questions, (answers) =>
    onAnswer({ kind: "answer", answers }),
  );
  const { step, last, chosen, choose, words, write, canSubmit, submit, back } = steps ?? ownSteps;
  const bottom = place.kind === "bottom" ? place : undefined;
  const [expanded, setExpanded] = useState(false);
  const reasonId = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLElement>(null);
  useImperativeHandle(ref, () => section.current ?? document.body, []);
  const shownAt = useRef(Number.POSITIVE_INFINITY);
  const shownStep = useRef(step);
  useEffect(() => {
    shownAt.current = performance.now();
    // The next question took the place of the option that had the keyboard, which goes on in the card.
    if (shownStep.current !== step && document.activeElement === document.body)
      section.current?.focus();
    shownStep.current = step;
  }, [step]);

  const line = requestLine(request);
  const delivery = state.state === "open" ? state.delivery : undefined;
  const ready = delivery !== undefined && delivery.state !== "sending";
  const question = questions[step];
  const own = ownWords(ask, step);
  const text = requestText(request);
  const textKey = JSON.stringify([step, text.fields]);
  const reading = useTextReading(textKey);
  const title = requestTitle(request, step);
  const explanation = requestExplanation(request);
  const hasText = Boolean(explanation) || (step === 0 && (about !== "" || text.fields.length > 0));
  const canApprove = ready && (!hasText || reading.read);
  const typing = words !== undefined;
  // At the bottom of the conversation the message field takes the words, and sends what is marked. A question that takes
  // no words leaves the field to the Bot, so what is marked is sent from here.
  const sendsHere = question && (bottom ? question.several && !own : question.several || typing);
  const hasFooter =
    !bottom ||
    sendsHere ||
    ask.kind === "approval" ||
    (ask.kind === "terminal" && bottom.onOpenTerminal);

  function send() {
    if (ready) submit();
  }

  function pick(option: number) {
    if (ready) choose(option);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (ask.kind === "approval") {
      if (!canApprove || line || !isCardShortcut(event)) return;
      event.preventDefault();
      onAnswer({ kind: "approve" });
      return;
    }
    if (!keys || typing || line || question?.several || event.repeat) return;
    if (event.metaKey || event.ctrlKey || event.altKey || !/^[1-9]$/u.test(event.key)) return;
    if (performance.now() - shownAt.current < KEYS_WAIT_MS) return;
    const option = Number(event.key) - 1;
    if (!question?.options[option]) return;
    event.preventDefault();
    pick(option);
  }

  const card = (
    <DecisionCardSurface
      ref={section}
      aria-label={`${guardrail ? "Guardrail" : "Question"}: ${title}`}
      data-slot="agent-request-card"
      data-ask={ask.kind}
      data-state={state.state}
      place={place.kind}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <CardHeader
        place={place}
        mark={
          guardrail &&
          place.kind === "needsYou" && (
            <span className="flex flex-none items-center gap-1.25 text-label font-semibold text-status-attention">
              <ShieldAlert aria-hidden="true" className="size-3.5" />
              Guardrail
            </span>
          )
        }
        what={
          place.kind === "needsYou"
            ? `${taskTitle} \u00b7 ${computerLabel(place.computer)}`
            : taskTitle
        }
        waiting={waiting}
      />
      {questions.length > 1 &&
        !line &&
        (back ? (
          <button
            type="button"
            aria-label={`Question ${step + 1} of ${questions.length}. Back to question ${step}`}
            onClick={back}
            className="-mt-0.5 mb-0.5 -ml-1.5 flex h-6 cursor-pointer items-center gap-1 self-start rounded-inner border-0 bg-transparent px-1.5 text-label text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
          >
            <ChevronLeft aria-hidden="true" className="size-3" strokeWidth={2} />
            {`Question ${step + 1} of ${questions.length}`}
          </button>
        ) : (
          <p className="m-0 -mt-0.5 mb-0.5 flex h-6 items-center text-label text-fg-muted">
            {`Question 1 of ${questions.length}`}
          </p>
        ))}
      <CardTitle>{title}</CardTitle>
      <DecisionOrigin origin={origin} onOpenOutside={onOpenOutside} />
      {hasText && (
        <CardReading key={textKey} ref={scroller} reading={reading}>
          {explanation && <CardText>{explanation}</CardText>}
          {about && step === 0 && <CardText raw>{about}</CardText>}
          {text.fields.length > 0 && step === 0 && <ApprovalText review={text} />}
        </CardReading>
      )}
      {question?.several && !line && <CardText>You can choose more than one.</CardText>}
      {state.state === "offline" && <CardBlock {...offlineNotice(state, "answer")} />}
      {question && question.options.length > 0 && !line && (
        <fieldset
          disabled={!ready}
          className="m-0 -mx-2 mt-1.5 min-w-0 border-0 p-0 group-data-bare/card:-mx-4.5 group-data-bare/card:mt-0.5 group-data-bare/card:-mb-1.5"
        >
          <RequestOptions
            // Another question starts at its first option.
            key={step}
            options={requestOptions(question)}
            ticked={question.several ? chosen.map(String) : undefined}
            keys={keys && !typing && ready}
            filled={!bottom}
            onChoose={({ id }) => pick(Number(id))}
          />
        </fieldset>
      )}
      {typing && own && !line && (
        <CardNote
          // Another question has its own words.
          key={`words-${step}`}
          label={own.label}
          value={words}
          readOnly={!ready}
          onChange={write}
          onSend={send}
          onCancel={() => write(undefined)}
        />
      )}
      {delivery?.state === "not_sent" && <CardProblem>Not sent. {delivery.reason}</CardProblem>}
      {!line && hasFooter && (
        <CardFooter>
          {!typing && <CardWayOut place={place} />}
          {ask.kind === "approval" && (
            <CardReadOn id={reasonId} text={scroller} reading={reading} />
          )}
          <CardActions>
            {ask.kind === "approval" && (
              <>
                <CardButton
                  tone="second"
                  disabled={!ready}
                  onClick={() => onAnswer({ kind: "decline" })}
                >
                  Decline
                </CardButton>
                <CardButton
                  tone="main"
                  shortcut="card"
                  disabled={!canApprove}
                  aria-describedby={canApprove ? undefined : reasonId}
                  onClick={() => onAnswer({ kind: "approve" })}
                >
                  {delivery?.state === "sending" ? "Sending\u2026" : "Approve"}
                </CardButton>
              </>
            )}
            {own &&
              !bottom &&
              (typing ? (
                <CardButton tone="plain" onClick={() => write(undefined)}>
                  Cancel
                </CardButton>
              ) : (
                <CardButton tone="second" disabled={!ready} onClick={() => write("")}>
                  {own.open}
                </CardButton>
              ))}
            {sendsHere && (
              <CardButton
                tone="main"
                shortcut={typing ? "field" : undefined}
                disabled={!ready || !canSubmit}
                onClick={send}
              >
                {delivery?.state === "sending"
                  ? "Sending\u2026"
                  : sendWord(own, last, question.several ? chosen.length : 0)}
              </CardButton>
            )}
            {ask.kind === "terminal" && bottom?.onOpenTerminal && (
              <CardButton tone="main" onClick={bottom.onOpenTerminal}>
                Open terminal
              </CardButton>
            )}
          </CardActions>
        </CardFooter>
      )}
    </DecisionCardSurface>
  );

  if (!line) return card;
  return (
    <div data-slot="agent-request-line" className="flex w-full max-w-170 flex-col gap-2">
      <SettledLineButton
        line={line}
        title={title}
        expanded={expanded}
        onToggle={() => setExpanded((open) => !open)}
      />
      {expanded && card}
    </div>
  );
}
