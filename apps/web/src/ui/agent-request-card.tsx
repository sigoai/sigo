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
import { useRequestSteps } from "@sigo/bots/headless";
import { ChevronLeft, ShieldAlert } from "lucide-react";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from "react";

import { ApprovalText } from "./approval-text.tsx";
import {
  CardActions,
  CardBlock,
  CardButton,
  CardEffect,
  CardFooter,
  CardHeader,
  CardNote,
  CardProblem,
  CardText,
  CardTitle,
  CardWayOut,
  DecisionCardSurface,
  isCardShortcut,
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
  readonly onAnswer: (reply: AgentRequestReply) => void;
  readonly ref?: Ref<HTMLElement> | undefined;
}

/** What an agent of a Bot asks its owner, because the Bot did not answer it (rules A19 and A24). */
export function AgentRequestCard({
  request,
  origin,
  onOpenOutside,
  place,
  onAnswer,
  ref,
}: AgentRequestCardProps) {
  const { ask, state, waiting, taskTitle, about, guardrail } = request;
  const questions = ask.kind === "questions" ? ask.questions : [];
  const { step, last, chosen, choose, words, write, canSubmit, submit, back } = useRequestSteps(
    questions,
    (answers) => onAnswer({ kind: "answer", answers }),
  );
  const [fullText, setFullText] = useState(false);
  const [expanded, setExpanded] = useState(false);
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
  const text = requestText(request, fullText);
  const canApprove = ready && text.state === "ready";
  const title = requestTitle(request, step);
  const explanation = requestExplanation(request);
  const typing = words !== undefined;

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
    if (typing || line || question?.several || event.repeat) return;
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
      over={place.kind === "needsYou"}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <CardHeader
        place={place}
        mark={
          guardrail && (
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
            className="mt-2.5 -mb-2 -ml-1.5 flex h-6 cursor-pointer items-center gap-1 self-start rounded-inner border-0 bg-transparent px-1.5 text-label text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
          >
            <ChevronLeft aria-hidden="true" className="size-3" strokeWidth={2} />
            {`Question ${step + 1} of ${questions.length}`}
          </button>
        ) : (
          <p className="m-0 mt-2.5 -mb-2 flex h-6 items-center text-label text-fg-muted">
            {`Question 1 of ${questions.length}`}
          </p>
        ))}
      <CardTitle>{title}</CardTitle>
      <DecisionOrigin origin={origin} onOpenOutside={onOpenOutside} />
      {explanation && <CardText>{explanation}</CardText>}
      {about && step === 0 && <CardText raw>{about}</CardText>}
      {question?.several && !line && <CardText>You can choose more than one.</CardText>}
      {text.fields.length > 0 && step === 0 && (
        <div className="mt-3">
          <ApprovalText review={text} stale={false} onShowFullText={() => setFullText(true)} />
        </div>
      )}
      {state.state === "offline" && <CardBlock {...offlineNotice(state, "answer")} />}
      {question && question.options.length > 0 && !line && (
        <fieldset disabled={!ready} className="m-0 -mx-2 mt-1.5 min-w-0 border-0 p-0">
          <RequestOptions
            // Another question starts at its first option.
            key={step}
            options={requestOptions(question)}
            ticked={question.several ? chosen.map(String) : undefined}
            keys={!typing && ready}
            filled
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
      {text.state === "closed" && !line && <CardEffect>{text.reason}</CardEffect>}
      {!line && (
        <CardFooter>
          <CardActions>
            {ask.kind === "approval" && (
              <>
                <CardButton
                  tone="main"
                  shortcut="card"
                  disabled={!canApprove}
                  onClick={() => onAnswer({ kind: "approve" })}
                >
                  {delivery?.state === "sending" ? "Sending\u2026" : "Approve"}
                </CardButton>
                <CardButton
                  tone="second"
                  disabled={!ready}
                  onClick={() => onAnswer({ kind: "decline" })}
                >
                  Decline
                </CardButton>
              </>
            )}
            {question && (question.several || typing) && (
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
            {own &&
              (typing ? (
                <CardButton tone="plain" onClick={() => write(undefined)}>
                  Cancel
                </CardButton>
              ) : (
                <CardButton tone="second" disabled={!ready} onClick={() => write("")}>
                  {own.open}
                </CardButton>
              ))}
          </CardActions>
          {!typing && <CardWayOut place={place} />}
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
