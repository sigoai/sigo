// Items of the "Handle one by one" Queue (board IOSQueue; Decision 0053 & 0057): the ordered queue of Bot decision
// cards and terminal Needs you entries, and the card shown for the current item. `MobileQueueScreen` owns the queue
// progress, answering, and the proof viewers these cards open.
import {
  formatBotRelativeTime,
  type BotDecisionAnswer,
  type BotProofMedia,
  type BotTaskInboxEntry,
} from "@sigo/bots/contract";
import { permissionPromptCard } from "@sigo/conversations/headless";
import { QUICK_REPLY_KEYS, type InboxEntry, type QuickReplyKey } from "@sigo/terminals/contract";
import { Text, View } from "react-native";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import {
  BotAvatar,
  BotDecisionCard,
  InitialTile,
  RequestCard,
  initialTileTone,
} from "../ui/index.ts";
import { tileLetter, tileName } from "./inbox-view.ts";

/** The key a request card button sends. The card's own quick keys name Esc `escape`. */
export function queueReplyKey(pressed: string): QuickReplyKey | undefined {
  const name = pressed === "escape" ? "esc" : pressed;
  return QUICK_REPLY_KEYS.find((key) => key === name);
}

export type MobileQueueItem =
  | { readonly kind: "bot_task"; readonly id: string; readonly entry: BotTaskInboxEntry }
  | { readonly kind: "terminal"; readonly id: string; readonly entry: InboxEntry };

/** Builds the ordered sequential triage queue combining Bot tasks and terminal Needs you entries. */
export function buildMobileQueueItems(
  botTasks: readonly BotTaskInboxEntry[],
  terminalEntries: readonly InboxEntry[],
): readonly MobileQueueItem[] {
  return [
    ...botTasks
      .filter((entry) => entry.inboxGroup === "attention" && entry.pendingCard !== undefined)
      .map((entry) => ({
        kind: "bot_task" as const,
        id: `bot:${entry.taskId}:${entry.pendingCard?.id ?? ""}`,
        entry,
      })),
    ...terminalEntries
      .filter((entry) => entry.group === "attention" && !entry.mark.muted)
      .map((entry) => ({
        kind: "terminal" as const,
        id: `term:${entry.reference.environmentId}:${entry.reference.coreId}:${entry.reference.terminalId}`,
        entry,
      })),
  ];
}

/** Proof media of a delivery card, opened in the media viewer. */
export interface QueueMediaRequest {
  readonly title: string;
  readonly media: readonly BotProofMedia[];
  readonly initialMediaId: string;
}

/** Current Bot task: its Bot, task number, and decision card with the delivery proof actions it supports. */
export function QueueBotItem({
  entry,
  now,
  busy,
  onAnswer,
  onReply,
  onOpenTerminal,
  onOpenPreview,
  onOpenFileDiff,
  onOpenMedia,
}: {
  readonly entry: BotTaskInboxEntry;
  readonly now: number;
  readonly busy: boolean;
  readonly onAnswer: (answer: BotDecisionAnswer) => Promise<boolean>;
  readonly onReply?: ((text: string) => Promise<boolean>) | undefined;
  readonly onOpenTerminal: (reference: NonNullable<BotTaskInboxEntry["terminalRef"]>) => void;
  /** Opens (or with `wake`, wakes) the live preview of a delivery proof. */
  readonly onOpenPreview?: ((proofId: string, wake: boolean) => void) | undefined;
  readonly onOpenFileDiff?: ((proofId: string, filePath?: string) => void) | undefined;
  readonly onOpenMedia: (request: QueueMediaRequest) => void;
}) {
  const card = entry.pendingCard;
  if (card === undefined) return null;
  const delivery = card.kind === "delivery" ? card.payload : undefined;
  const proofId = delivery?.proofId;
  const media = delivery?.media;
  const terminalRef = entry.terminalRef;
  return (
    <View className="gap-2.5" testID={`queue-bot-item-${entry.taskId}`}>
      <View className="flex-row items-center gap-2 px-1">
        <BotAvatar seed={entry.botAvatar.seed} tone={entry.botAvatar.tone} size="sm" />
        <Text className="text-body font-semibold text-fg">{entry.botName}</Text>
        <Text className="font-mono text-caption text-fg-subtle">{`#${entry.taskNumber}`}</Text>
      </View>
      <BotDecisionCard
        card={card}
        currentDeviceLabel={mobileDeviceLabel().name}
        timeLabel={`waiting ${formatBotRelativeTime(entry.since, now)}`}
        pending={busy}
        onAnswer={onAnswer}
        {...(onReply && { onReply })}
        {...(terminalRef && { onOpenTerminal: () => onOpenTerminal(terminalRef) })}
        {...(proofId &&
          onOpenPreview && {
            onOpenPreview: () => onOpenPreview(proofId, false),
            onWakePreview: () => onOpenPreview(proofId, true),
          })}
        {...(proofId &&
          onOpenFileDiff && {
            onOpenFileDiff: (filePath?: string) => onOpenFileDiff(proofId, filePath),
          })}
        {...(delivery &&
          media &&
          media.length > 0 && {
            onOpenMedia: (mediaId: string) =>
              onOpenMedia({ title: delivery.title, media, initialMediaId: mediaId }),
          })}
      />
    </View>
  );
}

/** Current terminal Needs you entry: its tile, title, agent, and the request card with reply keys. */
export function QueueTerminalItem({
  entry,
  now,
  others,
  onKey,
  onOpenTerminal,
  onInbox,
}: {
  readonly entry: InboxEntry;
  readonly now: number;
  /** Other items still waiting after this one. */
  readonly others: number;
  readonly onKey: (key: string) => void;
  readonly onOpenTerminal: () => void;
  readonly onInbox: () => void;
}) {
  const permissionCard = entry.permission
    ? permissionPromptCard(
        `inbox:${entry.reference.coreId}:${entry.reference.terminalId}:${entry.turn}`,
        entry.permission,
      )
    : undefined;
  return (
    <View
      testID={`queue-terminal-item-${entry.reference.terminalId}`}
      className="gap-3 rounded-card border border-line-hair bg-surface-card p-4"
    >
      <View className="flex-row items-center gap-2.5">
        <InitialTile letter={tileLetter(entry)} tone={initialTileTone(tileName(entry))} />
        <View className="min-w-0 flex-1">
          <Text numberOfLines={1} className="text-title font-semibold text-fg">
            {entry.title}
          </Text>
          <Text numberOfLines={1} className="text-caption text-fg-subtle">
            {entry.agent ?? "terminal"}
          </Text>
        </View>
      </View>
      <RequestCard
        quickKeys
        // Without a request there is nothing a key could answer: the card leads to the terminal only.
        inTerminal={entry.request === null}
        waitedSince={entry.since}
        now={now}
        question={permissionCard?.question ?? entry.message ?? "Waiting for your reply"}
        {...(permissionCard?.options && { options: permissionCard.options })}
        {...(permissionCard?.tool && { tool: permissionCard.tool })}
        others={others}
        onKey={onKey}
        onTerminal={onOpenTerminal}
        onInbox={onInbox}
      />
    </View>
  );
}
