import {
  decisionCardLine,
  isTurnErrorCard,
  turnErrorWords,
  type ApprovalReview,
  type BotDecisionAnswer,
  type BotAttachment,
  type BotDecisionCardView,
  type QuestionDecisionOption,
  type SettledLine,
} from "@sigo/bots/contract";
import { useApprovalReview } from "@sigo/bots/headless";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";

import { ApprovalText } from "./approval-text.tsx";
import { CardReading, CardReadOn } from "./card-reading.tsx";
import { isCardShortcut } from "./decision-card-marks.tsx";
import {
  CardActions,
  CardBlock,
  CardButton,
  CardCode,
  CardEffect,
  CardFooter,
  CardProblem,
  CardQuietButton,
  CardText,
  CardTitle,
  DecisionCardSurface,
  SettledLineButton,
} from "./decision-card-parts.tsx";
import { DecisionOrigin } from "./decision-origin.tsx";
import { RequestOptions } from "./request-card.tsx";
import { TaskProposal } from "./task-proposal.tsx";

export interface BotDecisionCardProps {
  readonly card: BotDecisionCardView;
  /** This device, to tell an answer given here from one of another device. */
  readonly currentDeviceLabel: string;
  /** How long ago it was settled, such as `2m`. */
  readonly when: string;
  readonly botName: string;
  /** An answer is on its way. */
  readonly pending?: boolean | undefined;
  /** Why the last answer did not leave (rule A14). */
  readonly problem?: string | undefined;
  /** The computer of the Bot while it cannot be reached; then nothing can be answered. */
  readonly offlineComputer?: string | undefined;
  /** False while a message is being written: a digit belongs to it. */
  readonly keys?: boolean | undefined;
  readonly onAnswer: (answer: BotDecisionAnswer) => void;
  /** The parts of a card that sets something up. */
  readonly settingContent?: ReactNode | undefined;
  readonly onUseAnotherModel?: (() => void) | undefined;
  /** Opens the question `Start fresh?` about this conversation. */
  readonly onStartFresh?: (() => void) | undefined;
  /** To where a fresh start ends the approvals that text from outside causes (decision 0205). */
  readonly onOpenBotSettings?: (() => void) | undefined;
  /** To the Outside conversation in which somebody asked for this (decision 0219). */
  readonly onOpenOutside?: ((id: string) => void) | undefined;
  readonly ref?: Ref<HTMLElement> | undefined;
}

/**
 * What a Bot itself asks for (BotDecisionCard board, decisions 0024, 0050 and 0225). While it waits it stands in the card
 * at the bottom of the conversation, and words go in the message field below it. Afterwards it is one line in the text.
 */
export function BotDecisionCard(props: BotDecisionCardProps) {
  const { card, currentDeviceLabel, when } = props;
  const line = decisionCardLine(card, when, currentDeviceLabel);
  return line ? <SettledDecision {...props} line={line} /> : <OpenDecision {...props} />;
}

function OpenDecision({
  ref,
  card,
  botName,
  offlineComputer,
  pending = false,
  problem,
  keys = true,
  settingContent,
  onAnswer,
  ...props
}: BotDecisionCardProps) {
  const reasonId = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const { review, cause, textKey, reading } = useApprovalReview(card, botName);
  const question = card.kind === "question" ? card.payload : undefined;
  // Other people's words led to it, so it is started like a guardrail is approved, and never by a digit.
  const proposal = question?.proposal !== undefined;
  const files = card.kind === "question" ? card.attachments : undefined;
  const off = pending || offlineComputer !== undefined;
  const canApprove = !off && review?.state === "ready" && reading.read;
  const words = card.kind === "error" ? turnErrorWords(card.payload, botName) : undefined;

  function choose({ key, label }: QuestionDecisionOption) {
    onAnswer({ kind: "option", optionKey: key, label });
  }

  function approve() {
    if (!canApprove) return;
    const start = question?.options[0];
    if (!start) onAnswer({ decision: "approve", fullTextOpened: true });
    else
      onAnswer({
        kind: "option",
        optionKey: start.key,
        label: start.label,
        fullTextOpened: true,
      });
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if ((card.kind === "guardrail" || proposal) && isCardShortcut(event)) {
      event.preventDefault();
      approve();
    }
    if (!question || proposal || !keys || off || event.repeat) return;
    if (event.metaKey || event.ctrlKey || event.altKey || !/^[1-9]$/u.test(event.key)) return;
    const option = question.options[Number(event.key) - 1];
    if (!option) return;
    event.preventDefault();
    choose(option);
  }

  return (
    <DecisionCardSurface
      ref={ref}
      place="bottom"
      data-slot="bot-decision-card"
      data-card-id={card.id}
      data-kind={card.kind}
      data-state="open"
      aria-label={`${card.kind === "guardrail" ? "Needs your approval: " : ""}${proposal ? "Proposed Task: " : ""}${words?.title ?? card.payload.title}`}
      // Focused when the page opens because it needs the person (rule A16).
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <CardTitle>{words?.title ?? card.payload.title}</CardTitle>
      <DecisionOrigin origin={card.origin} onOpenOutside={props.onOpenOutside} />
      {words && <CardText raw>{words.text}</CardText>}
      {(card.kind === "question" || card.kind === "setting") &&
        !proposal &&
        card.payload.prompt !== card.payload.title && (
          <CardText raw>{card.payload.prompt}</CardText>
        )}
      {/* Text from outside is the whole reason; a rule has a name. */}
      {cause && (
        <CardText>
          {cause.kind === "outside_text"
            ? cause.detail
            : `${cause.label}: this always comes to you.`}
        </CardText>
      )}
      {review && (
        <CardReading key={textKey} ref={scroller} reading={reading}>
          <ReviewedText {...{ proposal, review, files }} />
          {cause?.kind === "rule" && cause.detail && (
            <div className="mt-2">
              <CardText>{cause.detail}</CardText>
            </div>
          )}
        </CardReading>
      )}
      {words?.message && <YourMessage>{words.message}</YourMessage>}
      {words?.said && <CardCode label={words.said.label}>{words.said.text}</CardCode>}
      {settingContent && <div className="mt-2.5">{settingContent}</div>}
      {offlineComputer !== undefined && (
        <CardBlock title={`${offlineComputer} is offline`} text="You can answer when it is back." />
      )}
      {question && !proposal && question.options.length > 0 && (
        <fieldset disabled={off} className="m-0 -mx-4.5 mt-0.5 -mb-1.5 min-w-0 border-0 p-0">
          <RequestOptions
            options={question.options.map(({ key, label, description = "" }) => ({
              id: key,
              label,
              description,
            }))}
            ticked={undefined}
            keys={keys && !off}
            onChoose={({ id }) => {
              const option = question.options.find(({ key }) => key === id);
              if (option) choose(option);
            }}
          />
        </fieldset>
      )}
      {problem && <CardProblem>{problem}</CardProblem>}
      {review && review.state !== "ready" && (
        <div id={reasonId}>
          <CardEffect>{review.reason}</CardEffect>
        </div>
      )}
      {(card.kind === "guardrail" || proposal) && (
        <CardFooter>
          {cause?.kind === "outside_text" && props.onOpenBotSettings && (
            <CardQuietButton onClick={props.onOpenBotSettings}>Open Settings</CardQuietButton>
          )}
          {review?.state === "ready" && (
            <CardReadOn id={reasonId} text={scroller} reading={reading} />
          )}
          <CardActions>
            <CardButton
              tone="second"
              disabled={off}
              onClick={() => {
                const decline = question?.options[1];
                if (decline) choose(decline);
                else onAnswer({ decision: "reject" });
              }}
            >
              {question?.options[1]?.label ?? "Decline"}
            </CardButton>
            <CardButton
              tone="main"
              shortcut="card"
              disabled={!canApprove}
              aria-describedby={canApprove ? undefined : reasonId}
              // Return alone never approves (decision 0050); with the command key it does.
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (event.metaKey || event.ctrlKey) approve();
              }}
              onClick={approve}
            >
              {question?.options[0]?.label ?? "Approve"}
            </CardButton>
          </CardActions>
        </CardFooter>
      )}
      {words && (
        <CardFooter>
          <CardActions>
            {words.steps.toReversed().map((step) => (
              <CardButton
                key={step.label}
                tone={step === words.steps[0] ? "main" : "second"}
                disabled={off}
                onClick={() => {
                  if ("answer" in step) onAnswer(step.answer);
                  else if (step.opens === "models") props.onUseAnotherModel?.();
                  else props.onStartFresh?.();
                }}
              >
                {step.label}
              </CardButton>
            ))}
          </CardActions>
        </CardFooter>
      )}
      {card.kind === "setting" && (
        <CardFooter>
          <CardActions>
            <CardButton
              tone="second"
              disabled={off}
              onClick={() => onAnswer({ decision: "later" })}
            >
              {card.payload.secondaryLabel ?? "Later"}
            </CardButton>
            <CardButton
              tone="main"
              disabled={off}
              onClick={() => onAnswer({ decision: "confirm" })}
            >
              {card.payload.primaryLabel}
            </CardButton>
          </CardActions>
        </CardFooter>
      )}
    </DecisionCardSurface>
  );
}

/** One line that opens what was asked again, without its buttons (rule A13). */
function SettledDecision({
  card,
  botName,
  line,
  onOpenOutside,
}: BotDecisionCardProps & { readonly line: SettledLine }) {
  const [expanded, setExpanded] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const { review, textKey, reading } = useApprovalReview(card, botName);
  const words =
    isTurnErrorCard(card) && card.kind === "error"
      ? turnErrorWords(card.payload, botName)
      : undefined;
  const title = words?.title ?? card.payload.title;
  const proposal = card.kind === "question" && card.payload.proposal !== undefined;
  const files = card.kind === "question" ? card.attachments : undefined;
  const about =
    words?.text ??
    ("prompt" in card.payload
      ? card.payload.prompt
      : "summary" in card.payload
        ? card.payload.summary
        : "");
  const note =
    card.kind === "guardrail" && card.answer?.decision === "reject" ? card.answer.note?.trim() : "";
  return (
    <div
      data-slot="bot-decision-card"
      data-card-id={card.id}
      data-kind={card.kind}
      data-state={card.status === "answered" ? "resolved" : "stale"}
      className="flex w-full max-w-170 flex-col gap-2"
    >
      <SettledLineButton
        line={line}
        title={title}
        expanded={expanded}
        onToggle={() => setExpanded((open) => !open)}
      />
      {expanded && (
        <DecisionCardSurface aria-label={title} tabIndex={-1}>
          <CardTitle>{title}</CardTitle>
          <DecisionOrigin origin={card.origin} onOpenOutside={onOpenOutside} />
          {about && about !== title && !proposal && <CardText raw>{about}</CardText>}
          {review && (
            <CardReading key={textKey} ref={scroller} reading={reading}>
              <ReviewedText {...{ proposal, review, files }} />
            </CardReading>
          )}
          {words?.message && <YourMessage>{words.message}</YourMessage>}
          {words?.said && <CardCode label={words.said.label}>{words.said.text}</CardCode>}
          {note && (
            <div className="mt-3">
              <CardText raw>You said: {note}</CardText>
            </div>
          )}
        </DecisionCardSurface>
      )}
    </div>
  );
}

/** What has to be read whole before it is approved or started. */
function ReviewedText({
  proposal,
  review,
  files,
}: {
  readonly proposal: boolean;
  readonly review: ApprovalReview;
  readonly files: readonly BotAttachment[] | undefined;
}) {
  return proposal ? (
    <TaskProposal review={review} files={files} />
  ) : (
    <ApprovalText review={review} />
  );
}

function YourMessage({ children }: { readonly children: string }) {
  return (
    <p
      role="group"
      aria-label="Your message"
      className="m-0 mt-2.5 self-start rounded-card bg-fill-regular px-3.5 py-2 text-body-lg leading-5.25 wrap-anywhere whitespace-pre-wrap"
    >
      {children}
    </p>
  );
}
