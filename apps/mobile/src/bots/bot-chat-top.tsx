// What stands above the message field of a Bot (IOSBotChat board, decision 0225), one thing at a time: what the Bot or
// one of its agents asks, then a result, then which terminal to lend, then whether old messages are still wanted, else what
// keeps the Bot from working, else the model it needs. An offline computer comes back by itself, so it is a line and no card (0277).
import {
  agentOf,
  failureWords,
  formatBotRelativeTime,
  requestTitle,
  turnErrorWords,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotModelReadiness,
  type BotSummary,
  type CoreTerminalRef,
} from "@sigo/bots/contract";
import type {
  BotActionTarget,
  BotAsk,
  BotReply,
  LivePreviewTarget,
  LocalTaskAnswer,
  ReviewChangesRef,
  WaitingQuestion,
} from "@sigo/bots/headless";
import type { CliSubscriptionKind } from "@sigo/model-access/contract";
import { modelAccessOverviewQueryOptions } from "@sigo/model-access/headless";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { KeyboardController } from "react-native-keyboard-controller";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import {
  AgentRequestCard,
  BotDecisionCard,
  FailedQuestionCard,
  LendProposalCard,
  type LendProposalCardProps,
} from "../ui/index.ts";
import { FoldedQuestion } from "../ui/patterns/chat-thread/ChatBottomCard.tsx";
import { ChatNote, type ChatNoteButton } from "../ui/patterns/chat-thread/ChatNote.tsx";
import { useAfter } from "../ui/patterns/chat-thread/useAfter.ts";
import { NEW_CARD_MS } from "../ui/patterns/request-card/useChatAnswer.ts";
import { previewOf } from "./bot-local-task-cards.tsx";
import { BotModelFixCard } from "./bot-model-fix-card.tsx";
import { BotProposalCard } from "./bot-proposal-card.tsx";
import { FieldAbout, StillWantedNote } from "./bot-waiting-field.tsx";
import type { ConnectorCards } from "./connectors/use-connector-cards.tsx";
import { LocalTaskCard } from "./local-task-card.tsx";
import type { WaitingResult } from "./use-waiting-result.ts";

/** What keeps the Bot from working, whatever is written to it. */
export type BotBlock = "quota" | "offline" | "paused";

/** The first thing that keeps the Bot from work. */
export function botBlock(is: {
  readonly quotaExhausted: boolean;
  readonly offline: boolean;
  readonly paused: boolean;
}): BotBlock | undefined {
  if (is.quotaExhausted) return "quota";
  if (is.offline) return "offline";
  return is.paused ? "paused" : undefined;
}

export interface BotChatTopProps {
  readonly bot: BotSummary;
  readonly target: BotActionTarget | undefined;
  /** What waits for the owner; the card shows the first. */
  readonly ask: BotAsk | undefined;
  /** A result to look at, when nothing is asked before it (decision 0279). */
  readonly result: WaitingResult | undefined;
  /** Whether messages that waited for hours are still wanted. */
  readonly question: WaitingQuestion | undefined;
  /** Terminals that the Bot offers to look after. */
  readonly proposal: LendProposalCardProps | undefined;
  /** Why the last answer to the ask did not leave. */
  readonly askProblem: string | undefined;
  readonly busy: boolean;
  readonly block: BotBlock | undefined;
  readonly live: boolean;
  /** The computer cannot be reached at all. */
  readonly offline: boolean;
  readonly environmentName: string;
  readonly resetTimeLabel: string | undefined;
  readonly modelReadiness: BotModelReadiness | undefined;
  readonly signingIn: boolean;
  readonly connectorCards: ConnectorCards;
  readonly now: number;
  readonly hasTerminal: (terminal: CoreTerminalRef) => boolean;
  readonly onAnswer: (card: BotDecisionCardView, answer: BotDecisionAnswer) => void;
  readonly onOpenTerminal: (terminal: CoreTerminalRef, title: string) => void;
  readonly onOpenSettings: () => void;
  readonly onOpenModel: () => void;
  /** Opens the question `Start fresh?` about the conversation that a card came from. */
  readonly onStartFresh: (card: BotDecisionCardView) => void;
  readonly onOpenOutside: (id: string) => void;
  readonly onOpenChanges: (changes: ReviewChangesRef) => void;
  readonly onOpenPreview: (preview: LivePreviewTarget) => void;
  /** Goes to the message field, which takes what should change. */
  readonly onRequestChanges: () => void;
  /** Leads to the result that took the place of the shown one. */
  readonly onShowNewer: (() => void) | undefined;
  readonly onSignIn: (codingPlan: CliSubscriptionKind) => void;
  readonly onResume: () => void;
  readonly onViewPlans: (() => void) | undefined;
  readonly onMoveBackToLocal: (() => void) | undefined;
}

/**
 * `typing`: the keyboard is up, so an ask is one line until it is down again. `changing`: the words in the field say what
 * should change about the result.
 */
export function botChatTop(
  props: BotChatTopProps,
  reply: BotReply,
  { typing, changing }: { readonly typing: boolean; readonly changing: boolean },
): ReactNode {
  const { ask, block, bot, modelReadiness, proposal, result } = props;
  if (block === "quota") {
    const { resetTimeLabel, onMoveBackToLocal, onViewPlans } = props;
    return (
      <ChatNote
        testID="bot-chat-quota"
        title={"Today\u2019s Cloud computer time is used up"}
        text={`${bot.name} goes on ${resetTimeLabel ? `at ${resetTimeLabel}` : "tomorrow"} by itself${onMoveBackToLocal ? ", or right now on your own computer" : ""}.`}
        buttons={[
          ...button("Move to your computer\u2026", "bot-chat-move-local", onMoveBackToLocal, true),
          ...button("See plans", "bot-chat-view-plans", onViewPlans),
        ]}
      />
    );
  }
  if (ask && !(proposal && ask.from === "bot" && ask.card.kind === "new_bot")) {
    if (typing) return <FoldedQuestion text={askWords(ask, bot.name, reply.steps.step)} />;
    return <Ask key={ask.key} {...props} ask={ask} reply={reply} />;
  }
  if (result)
    return typing ? (
      <WrittenResult title={result.task.title} changing={changing} />
    ) : (
      <Result {...props} result={result} reply={reply} />
    );
  if (proposal)
    return typing ? (
      <FoldedQuestion text={proposal.view.title} />
    ) : (
      <LendProposalCard {...proposal} />
    );
  if (props.question) return <StillWantedNote question={props.question} typing={typing} />;
  if (block === "offline") return null;
  if (block === "paused")
    return (
      <ChatNote
        testID="bot-chat-paused"
        title={`${bot.name} is paused`}
        text="Nothing is lost. It goes on as soon as you resume it."
        buttons={[
          {
            label: "Resume",
            primary: true,
            disabled: props.busy || !props.live,
            testID: "bot-chat-resume",
            onPress: props.onResume,
          },
        ]}
      />
    );
  if (modelReadiness && modelReadiness.state !== "ready")
    return (
      <BotModelFixCard
        botName={bot.name}
        runtime={bot.runtime}
        readiness={modelReadiness}
        onOpenModelSettings={props.onOpenModel}
        onSignIn={props.onSignIn}
        signingIn={props.signingIn}
      />
    );
  return null;
}

function Ask({
  ask,
  reply: { answerTask, steps },
  bot,
  ...props
}: BotChatTopProps & { readonly ask: BotAsk; readonly reply: BotReply }) {
  if (ask.from === "bot") {
    const { card } = ask;
    if (card.kind === "new_bot")
      return props.target ? (
        <OpenProposal {...props} card={card} bot={bot} target={props.target} />
      ) : null;
    if (card.kind === "connector")
      return props.connectorCards.render(card, {
        answering: props.busy,
        onNotNow: () => props.onAnswer(card, { decision: "not_now" }),
      });
    return (
      <BotDecisionCard
        card={card}
        currentDeviceLabel={mobileDeviceLabel().name}
        when={formatBotRelativeTime(card.createdAt, props.now)}
        botName={bot.name}
        pending={props.busy || !props.live}
        problem={props.askProblem}
        offlineComputer={props.offline ? props.environmentName : undefined}
        onAnswer={(answer) => props.onAnswer(card, answer)}
        onUseAnotherModel={props.onOpenModel}
        onStartFresh={() => props.onStartFresh(card)}
        onOpenBotSettings={props.onOpenSettings}
        onOpenOutside={props.onOpenOutside}
      />
    );
  }
  const { card } = ask;
  const { terminal } = card;
  const onAnswer = (answer: LocalTaskAnswer) => answerTask(card, answer);
  const place = {
    kind: "bottom",
    agent: agentOf(card.task.attempts.at(-1), bot.agentDriver),
    ...(terminal &&
      props.hasTerminal(terminal) && {
        onOpenTerminal: () => props.onOpenTerminal(terminal, card.task.title),
      }),
  } as const;
  const from = { origin: card.task.outsideOrigin, onOpenOutside: props.onOpenOutside };
  return card.kind === "request" ? (
    <AgentRequestCard
      {...from}
      request={card.view}
      place={place}
      steps={steps}
      onAnswer={onAnswer}
    />
  ) : (
    <FailedQuestionCard
      {...from}
      question={card.view}
      botName={bot.name}
      place={place}
      onAnswer={onAnswer}
    />
  );
}

function Result({
  result,
  reply: { answerTask },
  bot,
  ...props
}: BotChatTopProps & { readonly result: WaitingResult; readonly reply: BotReply }) {
  return (
    <LocalTaskCard
      key={result.key}
      card={result}
      botName={bot.name}
      place={{ kind: "bottom" }}
      onAnswer={(answer) => answerTask(result, answer)}
      onOpenOutside={props.onOpenOutside}
      onOpenChanges={props.onOpenChanges}
      onOpenPreview={previewOf(result, props.onOpenPreview)}
      onRequestChanges={props.onRequestChanges}
      onShowNewer={props.onShowNewer}
    />
  );
}

/** While the person writes, a result is one line. It says so when the words ask for changes. */
function WrittenResult({
  title,
  changing,
}: {
  readonly title: string;
  readonly changing: boolean;
}) {
  if (!changing) return <FoldedQuestion text={title} />;
  return (
    <FieldAbout
      text={`Changes to ${title}`}
      clear="Do not request changes"
      testID="bot-chat-changes-to"
      onClear={() => void KeyboardController.dismiss()}
    />
  );
}

function askWords(ask: BotAsk, botName: string, step: number): string {
  if (ask.from === "bot")
    return ask.card.kind === "error"
      ? turnErrorWords(ask.card.payload, botName).title
      : ask.card.payload.title;
  return ask.card.kind === "request"
    ? requestTitle(ask.card.view, step)
    : failureWords(ask.card.view.cause, botName).title;
}

function button(
  label: string,
  testID: string,
  onPress: (() => void) | undefined,
  primary = false,
): readonly ChatNoteButton[] {
  return onPress ? [{ label, testID, primary, onPress }] : [];
}

function OpenProposal({
  target,
  environmentName,
  live,
  busy,
  askProblem,
  card,
  bot,
  onAnswer,
}: Omit<BotChatTopProps, "ask"> & {
  readonly target: BotActionTarget;
  readonly card: Extract<BotDecisionCardView, { kind: "new_bot" }>;
}) {
  const { environmentKey, rpc } = target;
  const tappable = useAfter(NEW_CARD_MS, card.id);
  const models = useQuery(modelAccessOverviewQueryOptions(environmentKey, rpc, undefined, live));
  return (
    <BotProposalCard
      proposal={card.payload}
      botName={bot.name}
      computer={environmentName}
      plans={models.data?.codingPlans ?? []}
      pending={busy}
      checking={live && models.isPending}
      offline={!live}
      problem={
        askProblem ??
        (models.isError ? "Could not check models. Check the computer and try again." : undefined)
      }
      onAnswer={(answer) => {
        if (!tappable) return;
        if (models.isError && answer.decision === "create") {
          void models.refetch();
          return;
        }
        onAnswer(card, answer);
      }}
    />
  );
}
