import {
  decisionCardLine,
  isTurnErrorCard,
  turnErrorWords,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type SettledLine,
} from "@sigo/bots/contract";
import { useApprovalReview } from "@sigo/bots/headless";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { ChatQuote } from "../chat-thread/ChatNote.tsx";
import { useAfter } from "../chat-thread/useAfter.ts";
import { RequestOptions } from "../request-card/RequestOptions.tsx";
import { NEW_CARD_MS } from "../request-card/useChatAnswer.ts";
import {
  CardActions,
  CardBlock,
  CardButton,
  CardEffect,
  CardMessage,
  CardProblem,
  CardQuietButton,
  CardSurface,
  CardText,
  CardTitle,
  SettledLineButton,
} from "../review-card/cardParts.tsx";
import { ApprovalText } from "./ApprovalText.tsx";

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
  /** Long parts scroll by themselves; false where the page around the card does. */
  readonly scrolls?: boolean | undefined;
  readonly onAnswer: (answer: BotDecisionAnswer) => void;
  /** The parts of a card that sets something up. */
  readonly settingContent?: ReactNode | undefined;
  readonly onUseAnotherModel?: (() => void) | undefined;
  /** To where a fresh start ends the approvals that text from outside causes (decision 0205). */
  readonly onOpenBotSettings?: (() => void) | undefined;
  readonly testID?: string | undefined;
}

/**
 * What a Bot itself asks for (BotDecisionCard board, decisions 0024, 0050 and 0220). While it waits it stands in the card
 * at the bottom of the conversation, and words go in the message field below it. Afterwards it is one line in the text.
 */
export function BotDecisionCard(props: BotDecisionCardProps) {
  const { card, currentDeviceLabel, when } = props;
  const line = decisionCardLine(card, when, currentDeviceLabel);
  return line ? <SettledDecision {...props} line={line} /> : <OpenDecision {...props} />;
}

function OpenDecision({
  card,
  botName,
  pending = false,
  problem,
  offlineComputer,
  scrolls = true,
  onAnswer,
  settingContent,
  onUseAnotherModel,
  onOpenBotSettings,
  testID = `bot-decision-card-${card.id}`,
}: BotDecisionCardProps) {
  const { review, cause, showFullText } = useApprovalReview(card, botName);
  // A tap that was meant for what was here before is lost (rule A6).
  const settled = useAfter(NEW_CARD_MS, card.id);
  const off = pending || offlineComputer !== undefined;
  const words = card.kind === "error" ? turnErrorWords(card.payload, botName) : undefined;
  const title = words?.title ?? card.payload.title;
  const options = card.kind === "question" ? card.payload.options : [];

  function answer(value: BotDecisionAnswer) {
    if (settled) onAnswer(value);
  }

  return (
    <CardSurface
      label={`${card.kind === "guardrail" ? "Needs your approval: " : ""}${title}`}
      place="bottom"
      testID={testID}
    >
      <CardTitle>{title}</CardTitle>
      {words && <CardText>{words.text}</CardText>}
      {(card.kind === "question" || card.kind === "setting") && card.payload.prompt !== title && (
        <CardText>{card.payload.prompt}</CardText>
      )}
      {/* Text from outside is the whole reason; a rule has a name. */}
      {cause && (
        <CardText>
          {cause.kind === "outside_text"
            ? cause.detail
            : `${cause.label}: this always comes to you.`}
        </CardText>
      )}
      {review && <ApprovalText review={review} scrolls={scrolls} onShowFullText={showFullText} />}
      {cause?.kind === "rule" && cause.detail && (
        <View className="mt-1">
          <CardText>{cause.detail}</CardText>
        </View>
      )}
      {words?.message && <CardMessage>{words.message}</CardMessage>}
      {words?.said && <ChatQuote {...words.said} />}
      {settingContent && <View className="mt-2.5">{settingContent}</View>}
      {offlineComputer !== undefined && (
        <CardBlock title={`${offlineComputer} is offline`} text="You can answer when it is back." />
      )}
      {problem && <CardProblem>{problem}</CardProblem>}
      {options.length > 0 && (
        <View className="-mx-[18px] -mb-[14px] mt-3.5">
          <RequestOptions
            scrolls={scrolls}
            answering={{
              question: {
                several: false,
                options: options.map(({ key, label, description = "" }) => ({
                  id: key,
                  label,
                  description,
                })),
              },
              ticked: [],
              ready: settled && !off,
              choose: ({ id }) => {
                const option = options.find(({ key }) => key === id);
                if (option) answer({ kind: "option", optionKey: option.key, label: option.label });
              },
            }}
          />
        </View>
      )}
      {review && review.state !== "ready" && <CardEffect>{review.reason}</CardEffect>}
      {card.kind === "guardrail" && (
        <>
          <CardActions row>
            <CardButton
              tone="primary"
              disabled={off || review?.state !== "ready"}
              testID={`${testID}-approve`}
              onPress={() => answer({ decision: "approve", fullTextOpened: true })}
            >
              Approve
            </CardButton>
            <CardButton
              tone="secondary"
              disabled={off}
              testID={`${testID}-decline`}
              onPress={() => answer({ decision: "reject" })}
            >
              Decline
            </CardButton>
          </CardActions>
          {cause?.kind === "outside_text" && onOpenBotSettings && (
            <View className="-mb-2.5 mt-1">
              <CardQuietButton testID={`${testID}-open-settings`} onPress={onOpenBotSettings}>
                Open Settings
              </CardQuietButton>
            </View>
          )}
        </>
      )}
      {words && (
        <CardActions row={words.steps.every(({ label }) => label.length < 15)}>
          {words.steps.map(({ label, answer: value }, index) => (
            <CardButton
              key={label}
              tone={index === 0 ? "primary" : "secondary"}
              disabled={off}
              onPress={() => (value ? answer(value) : onUseAnotherModel?.())}
            >
              {label}
            </CardButton>
          ))}
        </CardActions>
      )}
      {card.kind === "setting" && (
        <CardActions>
          <CardButton tone="primary" disabled={off} onPress={() => answer({ decision: "confirm" })}>
            {card.payload.primaryLabel}
          </CardButton>
          <CardButton tone="secondary" disabled={off} onPress={() => answer({ decision: "later" })}>
            {card.payload.secondaryLabel ?? "Later"}
          </CardButton>
        </CardActions>
      )}
    </CardSurface>
  );
}

/** One line that opens what was asked again, without its buttons (rule A13). */
function SettledDecision({
  card,
  botName,
  line,
  testID = `bot-decision-card-${card.id}`,
}: BotDecisionCardProps & { readonly line: SettledLine }) {
  const [expanded, setExpanded] = useState(false);
  const { review, showFullText } = useApprovalReview(card, botName);
  const words =
    card.kind === "error" && isTurnErrorCard(card)
      ? turnErrorWords(card.payload, botName)
      : undefined;
  const title = words?.title ?? card.payload.title;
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
    <View testID={testID} className="gap-2">
      <SettledLineButton
        line={line}
        title={title}
        expanded={expanded}
        onToggle={() => setExpanded((open) => !open)}
      />
      {expanded && (
        <CardSurface label={title} testID={`${testID}-open`}>
          <CardTitle>{title}</CardTitle>
          {about && about !== title && <CardText>{about}</CardText>}
          {review && <ApprovalText review={review} scrolls={false} onShowFullText={showFullText} />}
          {words?.message && <CardMessage>{words.message}</CardMessage>}
          {words?.said && <ChatQuote {...words.said} />}
          {note && (
            <View className="mt-2">
              <CardText>{`You said: ${note}`}</CardText>
            </View>
          )}
        </CardSurface>
      )}
    </View>
  );
}
