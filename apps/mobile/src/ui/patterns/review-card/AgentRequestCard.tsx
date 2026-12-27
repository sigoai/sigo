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
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { ApprovalText } from "../bot-decision-card/ApprovalText.tsx";
import { DecisionOrigin, type DecisionOriginProps } from "../bot-decision-card/DecisionOrigin.tsx";
import { useAfter } from "../chat-thread/useAfter.ts";
import { RequestOptions } from "../request-card/RequestOptions.tsx";
import { NEW_CARD_MS } from "../request-card/useChatAnswer.ts";
import {
  CardActions,
  CardBlock,
  CardButton,
  CardEffect,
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

export interface AgentRequestCardProps {
  readonly request: AgentRequestView;
  readonly origin?: DecisionOriginProps["origin"];
  readonly onOpenOutside?: DecisionOriginProps["onOpenOutside"];
  readonly place: DecisionCardPlace;
  readonly onAnswer: (reply: AgentRequestReply) => void;
}

/** What an agent of a Bot asks its owner, because the Bot did not answer it (rules A19 and A24). */
export function AgentRequestCard({
  request,
  origin,
  onOpenOutside,
  place,
  onAnswer,
}: AgentRequestCardProps) {
  const colors = useThemeColors();
  const { ask, state, waiting, taskTitle, about, guardrail } = request;
  const questions = ask.kind === "questions" ? ask.questions : [];
  const { step, last, chosen, choose, words, write, canSubmit, submit, back } = useRequestSteps(
    questions,
    (answers) => onAnswer({ kind: "answer", answers }),
  );
  const [fullText, setFullText] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // A tap that was meant for what was here before is lost (rule A6).
  const settled = useAfter(NEW_CARD_MS, `question ${step}`);

  const line = requestLine(request);
  const delivery = state.state === "open" ? state.delivery : undefined;
  const ready = delivery !== undefined && delivery.state !== "sending";
  const question = questions[step];
  const own = ownWords(ask, step);
  const text = requestText(request, fullText);
  const title = requestTitle(request, step);
  const explanation = requestExplanation(request);
  const typing = words !== undefined;
  const steps = `Question ${step + 1} of ${questions.length}`;
  // Home shows that a Guardrail waits; what it would allow is read in the conversation (decision 0174).
  const review = place.kind === "home" && ask.kind === "approval" ? place.onOpenChat : undefined;

  function send() {
    if (ready) submit();
  }

  const card = (
    <CardSurface
      label={`${guardrail ? "Guardrail" : "Question"}: ${title}`}
      testID="agent-request-card"
    >
      <CardHeader
        place={place}
        mark={guardrail ? "guardrail" : undefined}
        what={
          place.kind === "home" ? `${taskTitle} \u00b7 ${computerLabel(place.computer)}` : taskTitle
        }
        waiting={waiting}
      />
      {questions.length > 1 &&
        !line &&
        (back ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${steps}. Back to question ${step}`}
            onPress={back}
            className="-mb-3 min-h-[48px] flex-row items-center gap-1.5 self-start"
          >
            <Icon name="chevron-back" size={12} color={colors.fgMuted} />
            <Text className="text-body text-fg-muted">{steps}</Text>
          </Pressable>
        ) : (
          <Text className="-mb-2 mt-3 text-body text-fg-muted">{steps}</Text>
        ))}
      <CardTitle>{title}</CardTitle>
      <DecisionOrigin origin={origin} onOpenOutside={onOpenOutside} />
      {explanation && <CardText>{explanation}</CardText>}
      {about !== "" && step === 0 && <CardText>{about}</CardText>}
      {question?.several && !line && <CardText>You can choose more than one.</CardText>}
      {!review && step === 0 && text.fields.length > 0 && (
        <View className="mt-3">
          <ApprovalText
            review={text}
            stale={false}
            testID="agent-request"
            onShowFullText={() => setFullText(true)}
          />
        </View>
      )}
      {state.state === "offline" && <CardBlock {...offlineNotice(state, "answer")} />}
      {question && question.options.length > 0 && !line && (
        <View className="-mx-[18px] mt-3">
          <RequestOptions
            scrolls={false}
            answering={{
              question: { several: question.several, options: requestOptions(question) },
              ticked: chosen.map(String),
              ready: ready && settled,
              choose: ({ id }) => choose(Number(id)),
            }}
          />
        </View>
      )}
      {typing && own && !line && (
        <CardNote
          // Another question has its own words.
          key={`words-${step}`}
          label={own.label}
          value={words}
          editable={ready}
          onChange={write}
        />
      )}
      {delivery?.state === "not_sent" && (
        <CardProblem>{`Not sent. ${delivery.reason}`}</CardProblem>
      )}
      {!review && text.state === "closed" && !line && <CardEffect>{text.reason}</CardEffect>}
      {!line && (ask.kind !== "terminal" || review) && (
        <CardActions>
          {review && (
            <CardButton tone="primary" onPress={review}>
              Review
            </CardButton>
          )}
          {ask.kind === "approval" && !review && (
            <>
              <CardButton
                tone="primary"
                disabled={!ready || text.state !== "ready"}
                onPress={() => onAnswer({ kind: "approve" })}
              >
                {delivery?.state === "sending" ? "Sending\u2026" : "Approve"}
              </CardButton>
              <CardButton
                tone="secondary"
                disabled={!ready}
                onPress={() => onAnswer({ kind: "decline" })}
              >
                Decline
              </CardButton>
            </>
          )}
          {question && (question.several || typing) && (
            <CardButton tone="primary" disabled={!ready || !canSubmit} onPress={send}>
              {delivery?.state === "sending"
                ? "Sending\u2026"
                : sendWord(own, last, question.several ? chosen.length : 0)}
            </CardButton>
          )}
          {own &&
            (typing ? (
              <CardButton tone="ghost" onPress={() => write(undefined)}>
                Cancel
              </CardButton>
            ) : (
              <CardButton tone="secondary" disabled={!ready} onPress={() => write("")}>
                {own.open}
              </CardButton>
            ))}
        </CardActions>
      )}
      {!line && !typing && <CardWaysOut place={place} offline={state.state === "offline"} />}
    </CardSurface>
  );

  if (!line) return card;
  return (
    <View className="gap-2">
      <SettledLineButton
        line={line}
        title={title}
        expanded={expanded}
        onToggle={() => setExpanded((open) => !open)}
      />
      {expanded && card}
    </View>
  );
}
