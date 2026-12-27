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
import { Text, View } from "react-native";

import { DecisionOrigin, type DecisionOriginProps } from "../bot-decision-card/DecisionOrigin.tsx";
import {
  CardActions,
  CardBlock,
  CardButton,
  CardHeader,
  CardNote,
  CardProblem,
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

  const about =
    place.kind === "home"
      ? [words.about, computerLabel(place.computer)].filter(Boolean).join(" \u00b7 ")
      : words.about;

  const card = (
    <CardSurface label={`Question, failed: ${title}`} testID="failed-question-card">
      <CardHeader place={place} mark="failed" what={about} waiting={waiting} />
      <CardTitle>{title}</CardTitle>
      <DecisionOrigin origin={origin} onOpenOutside={onOpenOutside} />
      <CardText>{canceling?.text ?? words.text}</CardText>
      {!canceling && words.said && (
        <View
          accessible
          accessibilityLabel={`${words.said.label}. ${words.said.text}`}
          className="mt-3 rounded-[12px] bg-surface-terminal px-3 py-2.5"
        >
          <Text selectable className="font-mono text-label text-fg-terminal">
            {words.said.text}
          </Text>
        </View>
      )}
      {!canceling && words.message && (
        <View className="mt-3 self-start rounded-[16px] bg-fill-regular px-4 py-2.5">
          <Text
            accessibilityLabel={`Your message. ${words.message}`}
            className="text-callout text-fg"
          >
            {words.message}
          </Text>
        </View>
      )}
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

      {!line && (
        <CardActions>
          {step.step === "choosing" &&
            words.steps.map((next, index) => (
              <CardButton
                key={next.kind}
                tone={index === 0 ? "primary" : "secondary"}
                disabled={!ready}
                onPress={() => choose(next)}
              >
                {next.label}
              </CardButton>
            ))}
          {step.step === "telling" && (
            <>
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
            </>
          )}
          {canceling && (
            <>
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
            </>
          )}
        </CardActions>
      )}
      {!line && step.step === "choosing" && (
        <CardWaysOut place={place} offline={state.state === "offline"} />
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
