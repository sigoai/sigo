import type { BotDecisionAnswer, BotDecisionCardView } from "@sigo/bots/contract";
import { formatBotRelativeTime } from "@sigo/bots/contract";

import { BotDecisionCard } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { ConnectServicesCardBody } from "../connectors/connect-services-card-body.tsx";
import { ConnectorCardInChat } from "../connectors/connector-card-in-chat.tsx";
import { AutomationCardBody } from "../routines/automation-card-body.tsx";
import { BotProposalInChat } from "./bot-proposal-in-chat.tsx";

/** What a Bot itself asks: open at the bottom of its conversation, and one line in the text once it is settled. */
export function BotAskCard({
  environmentId,
  bot,
  card,
  pending = false,
  problem,
  offlineComputer,
  keys,
  onAnswer,
  onUseAnotherModel,
  onStartFresh,
  onOpenBotSettings,
  onOpenOutside,
}: {
  readonly environmentId: string;
  readonly bot: { readonly id: string; readonly name: string };
  readonly card: BotDecisionCardView;
  readonly pending?: boolean;
  readonly problem?: string | undefined;
  readonly offlineComputer?: string | undefined;
  readonly keys?: boolean;
  readonly onAnswer: (answer: BotDecisionAnswer) => void;
  readonly onUseAnotherModel?: () => void;
  readonly onStartFresh?: () => void;
  readonly onOpenBotSettings?: () => void;
  readonly onOpenOutside?: ((id: string) => void) | undefined;
}) {
  const now = useNow();
  const when = formatBotRelativeTime(card.settledAt ?? card.createdAt, now);
  if (card.kind === "new_bot")
    return (
      <BotProposalInChat
        card={card}
        environmentId={environmentId}
        botName={bot.name}
        device={THIS_DEVICE}
        pending={pending}
        offline={offlineComputer !== undefined}
        problem={problem}
        onAnswer={onAnswer}
      />
    );
  if (card.kind === "connector")
    return (
      <ConnectorCardInChat
        environmentId={environmentId}
        bot={bot}
        card={card}
        when={when}
        currentDeviceLabel={THIS_DEVICE}
        pending={pending || offlineComputer !== undefined}
        onNotNow={() => onAnswer({ decision: "not_now" })}
      />
    );
  let settingContent;
  if (card.kind === "setting" && card.payload.settingKind === "connect")
    settingContent = (
      <ConnectServicesCardBody
        environmentId={environmentId}
        botId={bot.id}
        details={card.payload.details}
        disabled={card.status !== "pending"}
      />
    );
  if (card.kind === "setting" && card.payload.settingKind === "automation")
    settingContent = <AutomationCardBody details={card.payload.details} />;
  return (
    <BotDecisionCard
      card={card}
      currentDeviceLabel={THIS_DEVICE}
      when={when}
      botName={bot.name}
      pending={pending}
      problem={problem}
      offlineComputer={offlineComputer}
      keys={keys}
      onAnswer={onAnswer}
      settingContent={settingContent}
      onUseAnotherModel={onUseAnotherModel}
      onStartFresh={onStartFresh}
      onOpenBotSettings={onOpenBotSettings}
      onOpenOutside={onOpenOutside}
    />
  );
}

/** What `answerDecision` records as the device of an answer given here. */
export const THIS_DEVICE = "This computer";
