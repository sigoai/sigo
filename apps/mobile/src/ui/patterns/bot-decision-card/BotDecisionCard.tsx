import {
  answeredWhere,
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
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { BotMessage } from "../bot-message/BotMessage.tsx";
import { ChatQuote } from "../chat-thread/ChatNote.tsx";
import { useAfter } from "../chat-thread/useAfter.ts";
import { useChatLook } from "../chat-thread/useChatLook.ts";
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
import { CardReading } from "./CardReading.tsx";
import { DecisionOrigin } from "./DecisionOrigin.tsx";
import { TaskProposal } from "./TaskProposal.tsx";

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
  /** Opens the question `Start fresh?` about this conversation. */
  readonly onStartFresh?: (() => void) | undefined;
  /** To where a fresh start ends the approvals that text from outside causes (decision 0205). */
  readonly onOpenBotSettings?: (() => void) | undefined;
  /** To the Outside conversation in which somebody asked for this (decision 0219). */
  readonly onOpenOutside?: ((id: string) => void) | undefined;
  readonly testID?: string | undefined;
}

/**
 * What a Bot itself asks for (BotDecisionCard board, decisions 0024, 0050 and 0225). While it waits it stands in the card
 * at the bottom of the conversation, and words go in the message field below it. Afterwards it is one line in the text, and
 * a question is what was said: the question and the answer (decision 0279).
 */
export function BotDecisionCard(props: BotDecisionCardProps) {
  const { card, currentDeviceLabel, when } = props;
  const line = decisionCardLine(card, when, currentDeviceLabel);
  if (line && card.kind === "question" && card.status === "answered" && !card.payload.proposal)
    return <SaidQuestion {...props} card={card} answer={line.result} />;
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
  onStartFresh,
  onOpenBotSettings,
  onOpenOutside,
  testID = `bot-decision-card-${card.id}`,
}: BotDecisionCardProps) {
  const { review, cause, textKey, reading } = useApprovalReview(card, botName);
  const canApprove = review?.state === "ready" && reading.read;
  // A tap that was meant for what was here before is lost (rule A6).
  const settled = useAfter(NEW_CARD_MS, card.id);
  const off = pending || offlineComputer !== undefined;
  const words = card.kind === "error" ? turnErrorWords(card.payload, botName) : undefined;
  const title = words?.title ?? card.payload.title;
  const proposal = card.kind === "question" && card.payload.proposal !== undefined;
  const files = card.kind === "question" ? card.attachments : undefined;
  const options = card.kind === "question" ? card.payload.options : [];
  // A proposed Task has one option to start it and one not to.
  const [start, decline] = proposal ? options : [];

  function answer(value: BotDecisionAnswer) {
    if (settled) onAnswer(value);
  }

  function choose({ key, label }: QuestionDecisionOption, opened = false) {
    answer({
      kind: "option",
      optionKey: key,
      label,
      ...(opened && { fullTextOpened: true }),
    });
  }

  return (
    <CardSurface
      label={`${card.kind === "guardrail" ? "Needs your approval: " : ""}${proposal ? "Proposed Task: " : ""}${title}`}
      place="bottom"
      testID={testID}
    >
      <CardTitle>{title}</CardTitle>
      <DecisionOrigin
        origin={card.origin}
        onOpenOutside={onOpenOutside}
        testID={`${testID}-origin`}
      />
      {words && <CardText>{words.text}</CardText>}
      {(card.kind === "question" || card.kind === "setting") &&
        !proposal &&
        card.payload.prompt !== title && <CardText>{card.payload.prompt}</CardText>}
      {/* Text from outside is the whole reason; a rule has a name. */}
      {cause && (
        <CardText>
          {cause.kind === "outside_text"
            ? cause.detail
            : `${cause.label}: this always comes to you.`}
        </CardText>
      )}
      {review && (
        <CardReading key={textKey} reading={reading}>
          <ReviewedText {...{ proposal, review, files }} />
        </CardReading>
      )}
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
      {!proposal && options.length > 0 && (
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
                if (option) choose(option);
              },
            }}
          />
        </View>
      )}
      {review && review.state !== "ready" && <CardEffect>{review.reason}</CardEffect>}
      {start && decline && (
        <CardActions row>
          <CardButton
            tone="primary"
            disabled={off || !canApprove}
            testID={`${testID}-start`}
            onPress={() => choose(start, true)}
          >
            {start.label}
          </CardButton>
          <CardButton
            tone="secondary"
            disabled={off}
            testID={`${testID}-decline`}
            onPress={() => choose(decline)}
          >
            {decline.label}
          </CardButton>
        </CardActions>
      )}
      {card.kind === "guardrail" && (
        <>
          <CardActions row>
            <CardButton
              tone="primary"
              disabled={off || !canApprove}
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
          {words.steps.map((step, index) => (
            <CardButton
              key={step.label}
              tone={index === 0 ? "primary" : "secondary"}
              disabled={off}
              onPress={() => {
                if ("answer" in step) answer(step.answer);
                else if (step.opens === "models") onUseAnotherModel?.();
                else onStartFresh?.();
              }}
            >
              {step.label}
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

const SAID = { filled: true } as const;

/** What the Bot asked and what the owner said. A press on the question shows the rest of it. */
function SaidQuestion({
  card,
  answer,
  currentDeviceLabel,
  onOpenOutside,
  testID = `bot-decision-card-${card.id}`,
}: BotDecisionCardProps & {
  readonly card: Extract<BotDecisionCardView, { kind: "question" }>;
  readonly answer: string;
}) {
  const { reading } = useChatLook();
  const [expanded, setExpanded] = useState(false);
  const { title, prompt } = card.payload;
  const more = prompt !== "" && prompt !== title;
  const where = answeredWhere(card, currentDeviceLabel);
  return (
    <View testID={testID} className="gap-[8px]">
      <Pressable
        testID={`${testID}-question`}
        accessibilityRole={more ? "button" : "text"}
        accessibilityState={more ? { expanded } : {}}
        disabled={!more}
        onPress={() => setExpanded((open) => !open)}
        className="max-w-[88%] self-start rounded-[22px] bg-surface-card-plain px-[16px] py-[10px] active:opacity-70"
      >
        <Text className={`text-fg ${reading}`}>{title}</Text>
        {expanded && <Text className="mt-1 text-body text-fg-muted">{prompt}</Text>}
      </Pressable>
      <DecisionOrigin origin={card.origin} onOpenOutside={onOpenOutside} />
      {/* Own words are a message, which stands in the conversation by itself. */}
      {card.answer?.kind !== "text" && (
        <BotMessage id={card.id} look={SAID}>
          {answer}
        </BotMessage>
      )}
      {where !== undefined && (
        <Text className="mr-[4px] self-end text-label text-fg-muted">{where}</Text>
      )}
    </View>
  );
}

/** One line that opens what was asked again, without its buttons (rule A13). */
function SettledDecision({
  card,
  botName,
  line,
  onOpenOutside,
  testID = `bot-decision-card-${card.id}`,
}: BotDecisionCardProps & { readonly line: SettledLine }) {
  const [expanded, setExpanded] = useState(false);
  const { review, textKey, reading } = useApprovalReview(card, botName);
  const words =
    card.kind === "error" && isTurnErrorCard(card)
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
          <DecisionOrigin origin={card.origin} onOpenOutside={onOpenOutside} />
          {about && about !== title && !proposal && <CardText>{about}</CardText>}
          {review && (
            <CardReading key={textKey} reading={reading}>
              <ReviewedText {...{ proposal, review, files }} />
            </CardReading>
          )}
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
