import {
  agentOf,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotModelReadiness,
  type BotSummary,
  type CoreTerminalRef,
} from "@sigo/bots/contract";
import type { BotAsk, LocalTaskAnswer, RequestSteps, TaskAskCard } from "@sigo/bots/headless";

import {
  AgentRequestCard,
  BottomNotice,
  FailedQuestionCard,
  LendProposalCard,
  toast,
  type LendProposalCardProps,
} from "../../ui/index.ts";
import { BotAskCard } from "./bot-ask-card.tsx";
import { BotModelFix } from "./bot-model-fix-card.tsx";

export interface BotChatWebhookUrl {
  readonly title: string;
  readonly url: string;
  readonly copied: boolean;
}

/** What keeps the Bot from working, whatever is written to it. */
export type BotBlock = "quota" | "offline" | "paused";

export interface BotChatTopProps {
  readonly environmentId: string;
  readonly bot: BotSummary;
  /** What waits for the owner; the card shows the first. */
  readonly ask: BotAsk | undefined;
  /** Terminals that the Bot offers to look after. */
  readonly proposal: LendProposalCardProps | undefined;
  /** The questions of the agent that asks. */
  readonly steps: RequestSteps;
  /** Nothing is written, so a digit may answer. */
  readonly keys: boolean;
  readonly answerPending: boolean;
  /** Why the last answer to a card of the Bot did not leave. */
  readonly answerProblem: string | undefined;
  readonly block: BotBlock | undefined;
  readonly canReadLive: boolean;
  readonly updatingBot: boolean;
  readonly computerName: string;
  readonly offlineQueuedCount: number;
  readonly resetTimeLabel: string | undefined;
  readonly modelReadiness: BotModelReadiness | undefined;
  readonly claimedWebhookUrl: BotChatWebhookUrl | null;
  readonly onClaimedWebhookUrlChange: (value: BotChatWebhookUrl | null) => void;
  readonly onAnswerCard: (card: BotDecisionCardView, answer: BotDecisionAnswer) => void;
  readonly onAnswerTask: (card: TaskAskCard, answer: LocalTaskAnswer) => void;
  readonly hasTerminal: (terminal: CoreTerminalRef) => boolean;
  readonly onOpenTerminal: (terminal: CoreTerminalRef) => void;
  readonly onOpenSettings: () => void;
  readonly onOpenModelSettings: () => void;
  /** Opens the question `Start fresh?` about the conversation that a card came from. */
  readonly onStartFresh: (card: BotDecisionCardView) => void;
  readonly onOpenOutside: (id: string) => void;
  readonly onReplaceKey: (credentialId: string) => void;
  readonly onTogglePause: () => void;
  readonly onViewPlans: () => void;
  readonly onMoveToCloud: () => void;
  readonly onMoveToLocal: () => void;
}

/** Whether `BotChatTop` has something to show; the card draws a line and a deeper shadow under it. */
export function hasBotChatTop({
  claimedWebhookUrl,
  ask,
  proposal,
  block,
  modelReadiness,
}: Pick<
  BotChatTopProps,
  "claimedWebhookUrl" | "ask" | "proposal" | "block" | "modelReadiness"
>): boolean {
  return (
    claimedWebhookUrl !== null ||
    ask !== undefined ||
    proposal !== undefined ||
    block !== undefined ||
    (modelReadiness !== undefined && modelReadiness.state !== "ready")
  );
}

/**
 * What stands above the message field (DeskBotChat board, decision 0225), one thing at a time: what the Bot or one of
 * its agents asks, then which terminal to lend, else what keeps the Bot from working, else the model it needs.
 */
export function BotChatTop(props: BotChatTopProps) {
  const { ask, bot, block, modelReadiness } = props;
  if (props.claimedWebhookUrl)
    return <WebhookUrl url={props.claimedWebhookUrl} onChange={props.onClaimedWebhookUrlChange} />;
  if (block === "quota")
    return (
      <BottomNotice
        data-slot="bot-quota-notice"
        title={"Today\u2019s Cloud computer time is used up"}
        text={`${bot.name} goes on ${props.resetTimeLabel ? `at ${props.resetTimeLabel}` : "tomorrow"}, or right now on your own computer.`}
        actions={[
          { label: "See plans", second: true, run: props.onViewPlans },
          { label: "Move to your computer\u2026", run: props.onMoveToLocal },
        ]}
      />
    );
  if (ask && !(props.proposal && ask.from === "bot" && ask.card.kind === "new_bot"))
    return <Ask key={ask.key} {...props} ask={ask} />;
  if (props.proposal) return <LendProposalCard {...props.proposal} />;
  if (block === "offline") {
    const waits = props.offlineQueuedCount;
    return (
      <BottomNotice
        data-slot="bot-offline-notice"
        title={`${props.computerName} is offline`}
        text={`${bot.name} goes on by itself when it is back.${waits > 0 ? ` ${waits} ${waits === 1 ? "event waits" : "events wait"} for it.` : ""}`}
        actions={[{ label: "Move to the cloud\u2026", second: true, run: props.onMoveToCloud }]}
      />
    );
  }
  if (block === "paused")
    return (
      <BottomNotice
        data-slot="bot-paused-notice"
        title={`${bot.name} is paused`}
        text="Nothing is lost. It goes on as soon as you resume it."
        actions={[
          {
            label: "Resume",
            disabled: props.updatingBot || !props.canReadLive,
            run: props.onTogglePause,
          },
        ]}
      />
    );
  if (modelReadiness && modelReadiness.state !== "ready")
    return (
      <BotModelFix
        environmentId={props.environmentId}
        botId={bot.id}
        botName={bot.name}
        runtime={bot.runtime}
        readiness={modelReadiness}
        onOpenModelSettings={props.onOpenModelSettings}
        onReplaceKey={props.onReplaceKey}
      />
    );
  return null;
}

function Ask({ ask, ...props }: BotChatTopProps & { readonly ask: BotAsk }) {
  const { bot, keys } = props;
  if (ask.from === "bot")
    return (
      <BotAskCard
        environmentId={props.environmentId}
        bot={bot}
        card={ask.card}
        pending={props.answerPending}
        problem={props.answerProblem}
        offlineComputer={props.canReadLive ? undefined : props.computerName}
        keys={keys}
        onAnswer={(answer) => props.onAnswerCard(ask.card, answer)}
        onUseAnotherModel={props.onOpenModelSettings}
        onStartFresh={() => props.onStartFresh(ask.card)}
        onOpenBotSettings={props.onOpenSettings}
        onOpenOutside={props.onOpenOutside}
      />
    );
  const { card } = ask;
  const { terminal } = card;
  const onAnswer = (answer: LocalTaskAnswer) => props.onAnswerTask(card, answer);
  const place = {
    kind: "bottom",
    agent: agentOf(card.task.attempts.at(-1), bot.agentDriver),
    ...(terminal &&
      props.hasTerminal(terminal) && { onOpenTerminal: () => props.onOpenTerminal(terminal) }),
  } as const;
  const from = { origin: card.task.outsideOrigin, onOpenOutside: props.onOpenOutside };
  return card.kind === "request" ? (
    <AgentRequestCard
      {...from}
      request={card.view}
      place={place}
      steps={props.steps}
      keys={keys}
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

function WebhookUrl({
  url,
  onChange,
}: {
  readonly url: BotChatWebhookUrl;
  readonly onChange: (value: BotChatWebhookUrl | null) => void;
}) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(url.url);
      onChange({ ...url, copied: true });
    } catch {
      toast.error("Could not copy the address. Select it and copy it yourself.");
    }
  }
  return (
    <BottomNotice
      data-slot="chat-one-time-webhook-url"
      title="Copy this address now"
      text={`It starts ${url.title}, and it is shown only once. Whoever has it can use it.`}
      code={{ label: "Webhook address", text: url.url }}
      actions={[
        { label: "Done", second: true, run: () => onChange(null) },
        { label: url.copied ? "Copied" : "Copy", run: () => void copy() },
      ]}
    />
  );
}
