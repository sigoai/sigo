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
import { useState } from "react";
import { View } from "react-native";

import { DecisionOrigin, type DecisionOriginProps } from "../bot-decision-card/DecisionOrigin.tsx";
import { ChatQuote } from "../chat-thread/ChatNote.tsx";
import {
  CardActions,
  CardBlock,
  CardButton,
  CardHeader,
  CardNote,
  CardProblem,
  CardQuietButton,
  CardSurface,
  CardText,
  CardTitle,
  CardWaysOut,
  SettledLineButton,
  type DecisionCardPlace,
} from "./cardParts.tsx";

export interface FailedQuestionCardProps {
  readonly question: FailedQuestionView;
  readonly botName: string;
  readonly origin?: DecisionOriginProps["origin"];
  readonly onOpenOutside?: DecisionOriginProps["onOpenOutside"];
  readonly place: DecisionCardPlace;
  readonly onAnswer: (answer: FailureAnswer) => void;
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
    if (kind === "tell") setStep({ step: "telling", text: "" });
    else if (kind === "cancel_task") setStep({ step: "canceling" });
    else onAnswer({ kind });
  }

  function tell(typed: string) {
    const text = typed.trim();
    if (ready && text) onAnswer({ kind: "tell", text });
  }

  const bottom = place.kind === "bottom";
  const about =
    place.kind === "home"
      ? [words.about, computerLabel(place.computer)].filter(Boolean).join(" \u00b7 ")
      : words.about;
  // At the bottom of the conversation the words go in the message field, and giving the Task up stays quiet.
  const steps = bottom ? words.steps.filter(({ kind }) => kind === "restart") : words.steps;
  const giveUp = bottom ? words.steps.find(({ kind }) => kind === "cancel_task") : undefined;
  // The words of a program are on the page of the Task. Those of an agent that gave up say why.
  const said = bottom && cause.kind !== "gave_up" ? undefined : words.said;

  const card = (
    <CardSurface
      label={`Question, failed: ${title}`}
      place={place.kind}
      testID="failed-question-card"
    >
      <CardHeader place={place} mark="failed" what={about} waiting={waiting} />
      <CardTitle>{title}</CardTitle>
      <DecisionOrigin origin={origin} onOpenOutside={onOpenOutside} />
      <CardText>{canceling?.text ?? words.text}</CardText>
      {!canceling && said && <ChatQuote {...said} />}
      {state.state === "offline" && <CardBlock {...offlineNotice(state, "answer")} />}
      {step.step === "telling" && !line && (
        <CardNote
          label={words.ask}
          value={step.text}
          editable={ready}
          onChange={(text) => setStep({ step: "telling", text })}
        />
      )}
      {delivery?.state === "not_sent" && (
        <CardProblem>{`Not sent. ${delivery.reason}`}</CardProblem>
      )}

      {!line && step.step === "choosing" && (
        <>
          {steps.length > 0 && (
            <CardActions>
              {steps.map((next, index) => (
                <CardButton
                  key={next.kind}
                  tone={index === 0 ? "primary" : "secondary"}
                  disabled={!ready}
                  onPress={() => choose(next)}
                >
                  {next.label}
                </CardButton>
              ))}
            </CardActions>
          )}
          {giveUp && (
            <View className="-mb-2.5 mt-1">
              <CardQuietButton disabled={!ready} onPress={() => choose(giveUp)}>
                {giveUp.label}
              </CardQuietButton>
            </View>
          )}
          <CardWaysOut place={place} offline={state.state === "offline"} />
        </>
      )}
      {!line && step.step === "telling" && (
        <CardActions>
          <CardButton
            tone="primary"
            disabled={!ready || !step.text.trim()}
            onPress={() => tell(step.text)}
          >
            {delivery?.state === "sending" ? "Sending\u2026" : "Send"}
          </CardButton>
          <CardButton tone="ghost" onPress={() => setStep(CHOOSING)}>
            Cancel
          </CardButton>
        </CardActions>
      )}
      {canceling && (
        <CardActions>
          <CardButton
            tone="destructive"
            disabled={!ready}
            onPress={() => onAnswer({ kind: "cancel_task" })}
          >
            {canceling.confirm}
          </CardButton>
          <CardButton tone="ghost" onPress={() => setStep(CHOOSING)}>
            {canceling.keep}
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
        title={words.title}
        expanded={expanded}
        onToggle={() => setExpanded((open) => !open)}
      />
      {expanded && card}
    </View>
  );
}
