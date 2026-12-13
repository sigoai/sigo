// Home overlays: new-Bot sheet, single Bot decision screen, and the one-by-one queue.
import { getProofDiff, openLivePreview, wakeLivePreview } from "@sigo/bots/client";
import type { BotDecisionAnswer, BotTaskInboxEntry } from "@sigo/bots/contract";
import type { TerminalReference } from "@sigo/terminals/contract";

import { BotDecisionScreen } from "./bots/bot-decision-screen.tsx";
import { NewBotModal } from "./bots/new-bot-sheet.tsx";
import type { useAccountBots } from "./bots/use-account-bots.ts";
import { createMobileBotTransport, replyInboxRequest } from "./environment-api.ts";
import { relayConnectionFor } from "./environment/relay.ts";
import { MobileQueueScreen } from "./inbox/mobile-queue-screen.tsx";

type AccountBots = ReturnType<typeof useAccountBots>;

export interface HomeOverlaysProps {
  readonly service: URL;
  readonly accountBots: AccountBots;
  readonly attention: number;
  readonly now: number;
  readonly openTerminal: (reference: TerminalReference, title?: string) => void;
  readonly answerBotTaskCard: (
    entry: BotTaskInboxEntry,
    answer: BotDecisionAnswer,
  ) => Promise<{ readonly ok: boolean }>;
  readonly terminalAttentionEntries: Parameters<typeof MobileQueueScreen>[0]["terminalEntries"];
  readonly overlays: {
    readonly newBot: {
      readonly open: boolean;
      readonly computers: AccountBots["entries"] extends never
        ? never
        : Parameters<typeof NewBotModal>[0]["computers"];
      readonly existingCount: number;
      readonly onOpen: () => void;
      readonly onClose: () => void;
      readonly onOpenSettings: () => void;
      readonly openBot: (
        ref: { environmentId: string; botId: string },
        name: string,
        online: boolean,
      ) => void;
    };
    readonly decision: {
      readonly entry: BotTaskInboxEntry | undefined;
      readonly onClose: () => void;
    };
    readonly queue: {
      readonly open: boolean;
      readonly onClose: () => void;
    };
  };
}

export function HomeOverlays(props: HomeOverlaysProps) {
  const { service, accountBots, attention, now, openTerminal, answerBotTaskCard } = props;
  const { overlays } = props;
  const inspectingCard = overlays.decision.entry;
  return (
    <>
      <NewBotModal
        visible={overlays.newBot.open}
        computers={overlays.newBot.computers}
        cloudUsage={accountBots.cloudUsage}
        existingCount={overlays.newBot.existingCount}
        onClose={() => overlays.newBot.onClose()}
        onUpgrade={() => {
          overlays.newBot.onClose();
          overlays.newBot.onOpenSettings();
        }}
        onProvisionCloud={() => accountBots.provisionCloudEnvironment()}
        onCreate={async (environmentId, request) => {
          const created = await accountBots.createBotOnEnvironment(environmentId, request);
          const computer = overlays.newBot.computers.find((item) => item.id === environmentId);
          overlays.newBot.openBot(
            { environmentId, botId: created.id },
            computer?.name ?? "Cloud computer",
            true,
          );
        }}
      />
      {inspectingCard?.pendingCard && (
        <BotDecisionScreen
          service={service}
          environmentId={inspectingCard.environmentId}
          botName={inspectingCard.botName}
          card={inspectingCard.pendingCard}
          moreCount={Math.max(0, attention - 1)}
          onClose={() => overlays.decision.onClose()}
          onAnswer={(answer) => answerBotTaskCard(inspectingCard, answer)}
          onReply={async (text) => {
            const card = inspectingCard.pendingCard;
            if (!card) return;
            await accountBots.replyBotDecision(inspectingCard.environmentId, {
              botId: inspectingCard.botId,
              cardId: card.id,
              text,
              operationId: `${card.id}-${Date.now()}`,
            });
          }}
          onOpenTerminal={(reference) => openTerminal(reference, inspectingCard.title)}
          onOpenPreview={async (proofId, wake) => {
            const transport = createMobileBotTransport(
              relayConnectionFor(service, inspectingCard.environmentId),
            );
            const res = wake
              ? await wakeLivePreview(transport, inspectingCard.botId, proofId)
              : await openLivePreview(transport, {
                  botId: inspectingCard.botId,
                  proofId,
                });
            return res.ok ? res : { ok: false as const, note: res.note };
          }}
          onFetchDiff={async (proofId, filePath) => {
            const transport = createMobileBotTransport(
              relayConnectionFor(service, inspectingCard.environmentId),
            );
            return getProofDiff(transport, {
              botId: inspectingCard.botId,
              proofId,
              ...(filePath !== undefined && { filePath }),
            });
          }}
        />
      )}
      <MobileQueueScreen
        visible={overlays.queue.open}
        service={service}
        botTasks={accountBots.inboxTasks}
        terminalEntries={props.terminalAttentionEntries}
        now={now}
        onClose={() => overlays.queue.onClose()}
        onAnswerBotCard={answerBotTaskCard}
        onReplyBotCard={async (entry, text) => {
          const card = entry.pendingCard;
          if (!card) return;
          await accountBots.replyBotDecision(entry.environmentId, {
            botId: entry.botId,
            cardId: card.id,
            text,
            operationId: `${card.id}-${Date.now()}`,
          });
        }}
        onOpenBotPreview={async (entry, proofId, wake) => {
          const transport = createMobileBotTransport(
            relayConnectionFor(service, entry.environmentId),
          );
          const res = wake
            ? await wakeLivePreview(transport, entry.botId, proofId)
            : await openLivePreview(transport, { botId: entry.botId, proofId });
          return res.ok ? res : { ok: false as const, note: res.note };
        }}
        onFetchBotDiff={async (entry, proofId, filePath) => {
          const transport = createMobileBotTransport(
            relayConnectionFor(service, entry.environmentId),
          );
          return getProofDiff(transport, {
            botId: entry.botId,
            proofId,
            ...(filePath !== undefined && { filePath }),
          });
        }}
        onOpenTerminal={(reference, title) => openTerminal(reference, title)}
        onTerminalKey={async (entry, key) => {
          if (!entry.request) return;
          const mapped =
            key === "1" || key === "2" || key === "3" || key === "enter"
              ? ({ kind: "key", key } as const)
              : key === "escape"
                ? ({ kind: "key", key: "esc" } as const)
                : ({ kind: "text", text: key } as const);
          await replyInboxRequest(
            relayConnectionFor(service, entry.reference.environmentId),
            entry.request,
            mapped,
            AbortSignal.timeout(25_000),
          );
        }}
      />
    </>
  );
}
