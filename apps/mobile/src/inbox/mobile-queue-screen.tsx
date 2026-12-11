// Mobile "Handle one by one" Queue Mode screen (board IOSQueue; Decision 0053 & 0057).
// Includes both BotTasks (DecisionCards) and terminal Needs you entries sequentially.
// Swipe left/right ONLY skips; Guardrail and Delivery cards require explicit button approval after inspection.
import {
  formatBotRelativeTime,
  type BotDecisionAnswer,
  type BotProofMedia,
  type BotTaskInboxEntry,
  type GetProofDiffResponse,
} from "@sigo/bots/contract";
import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";
import { useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, View } from "react-native";

import {
  LivePreviewModal,
  ProofDiffModal,
  ProofMediaModal,
  type ActiveLivePreviewGrant,
} from "../bots/live-preview-sheet.tsx";
import { mobileDeviceLabel } from "../environment/device-label.ts";
import { backItem, type PageHeader } from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  BotAvatar,
  BotDecisionCard,
  Button,
  Callout,
  Icon,
  RequestCard,
  InitialTile,
  initialTileTone,
} from "../ui/index.ts";
import { tileLetter, tileName } from "./inbox-view.ts";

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
        id: `term:${entry.reference.environmentId}:${entry.reference.coreId}:${entry.reference.address}`,
        entry,
      })),
  ];
}

export function MobileQueueScreen({
  visible,
  service,
  botTasks,
  terminalEntries,
  now,
  onClose,
  onAnswerBotCard,
  onReplyBotCard,
  onOpenBotPreview,
  onFetchBotDiff,
  onOpenTerminal,
  onTerminalKey,
}: {
  readonly visible: boolean;
  readonly service: URL;
  readonly botTasks: readonly BotTaskInboxEntry[];
  readonly terminalEntries: readonly InboxEntry[];
  readonly now: number;
  readonly onClose: () => void;
  readonly onAnswerBotCard: (
    entry: BotTaskInboxEntry,
    answer: BotDecisionAnswer,
  ) => Promise<{ ok: boolean; reason?: string; answeredBy?: string }>;
  readonly onReplyBotCard?: ((entry: BotTaskInboxEntry, text: string) => Promise<void>) | undefined;
  readonly onOpenBotPreview?: (
    entry: BotTaskInboxEntry,
    proofId: string,
    wake: boolean,
  ) => Promise<ActiveLivePreviewGrant | { ok: false; note?: string | undefined }>;
  readonly onFetchBotDiff?: (
    entry: BotTaskInboxEntry,
    proofId: string,
    filePath?: string,
  ) => Promise<GetProofDiffResponse>;
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
  readonly onTerminalKey?: ((entry: InboxEntry, key: string) => Promise<void>) | undefined;
}) {
  const colors = useThemeColors();
  const [handledIds, setHandledIds] = useState<ReadonlySet<string>>(() => new Set());
  const [skippedIds, setSkippedIds] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [activePreview, setActivePreview] = useState<
    { readonly environmentId: string; readonly grant: ActiveLivePreviewGrant } | undefined
  >(undefined);
  const [diffState, setDiffState] = useState<{
    readonly visible: boolean;
    readonly loading: boolean;
    readonly data?: GetProofDiffResponse | undefined;
    readonly initialFilePath?: string | undefined;
    readonly error?: string | undefined;
  }>({ visible: false, loading: false });
  const [mediaState, setMediaState] = useState<
    | {
        readonly title: string;
        readonly media: readonly BotProofMedia[];
        readonly initialMediaId?: string | undefined;
      }
    | undefined
  >(undefined);

  if (!visible) return null;

  const allItems = buildMobileQueueItems(botTasks, terminalEntries);
  const remaining = allItems.filter((item) => !handledIds.has(item.id));
  const orderedRemaining = [
    ...remaining.filter((item) => !skippedIds.includes(item.id)),
    ...remaining.filter((item) => skippedIds.includes(item.id)),
  ];
  const current = orderedRemaining[0];
  const isDone = current === undefined;
  const totalCount = handledIds.size + orderedRemaining.length;
  const handledCount = handledIds.size;

  function markHandled(id: string) {
    setHandledIds((prev) => new Set([...prev, id]));
  }

  function skipCurrent() {
    if (!current || orderedRemaining.length <= 1) return;
    setNotice(null);
    setSkippedIds((prev) => [...prev.filter((id) => id !== current.id), current.id]);
  }

  async function handleAnswerBot(
    item: Extract<MobileQueueItem, { kind: "bot_task" }>,
    answer: BotDecisionAnswer,
  ) {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await onAnswerBotCard(item.entry, answer);
      if (res.ok) {
        markHandled(item.id);
      } else if (res.reason === "already_settled" || res.reason === "conflict") {
        setNotice(
          res.answeredBy
            ? `Already handled on ${res.answeredBy}.`
            : "Already handled on another device.",
        );
        markHandled(item.id);
      } else if (res.reason === "expired") {
        setNotice("This request has expired.");
        markHandled(item.id);
      } else {
        setNotice("Could not submit decision. Please try again.");
      }
    } catch {
      setNotice("Could not submit decision. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  const progress =
    totalCount > 0 ? (
      <View
        testID="queue-progress"
        accessibilityRole="progressbar"
        accessibilityLabel="Triage progress"
        className="flex-row items-center gap-1"
      >
        {[...Array(totalCount).keys()].map((slot) => (
          <View
            key={slot}
            style={[
              styles.dot,
              {
                width: slot === handledCount && !isDone ? 18 : 6,
                backgroundColor:
                  isDone || slot < handledCount
                    ? colors.statusDone
                    : slot === handledCount
                      ? colors.statusAttention
                      : colors.fillStrong,
              },
            ]}
          />
        ))}
      </View>
    ) : null;

  // Native pinned bar (IOSQueue, design decision 0125): the queue stays a full-screen Modal (orchestrator
  // decision 2) hosting a single-item native stack, so `Exit one by one` becomes the leading `‹ Inbox` back item.
  const header: PageHeader = {
    title: "One by one",
    left: [backItem({ title: "Inbox", onPress: onClose })],
    ...(!isDone &&
      orderedRemaining.length > 1 && {
        right: [
          {
            kind: "button",
            title: "Skip",
            accessibilityLabel: "Skip",
            testID: "queue-skip-button",
            onPress: skipCurrent,
          },
        ],
      }),
    titleView: (
      <View className="items-center gap-1">
        <Text accessibilityRole="header" className="text-body font-semibold text-fg">
          One by one
        </Text>
        {progress}
      </View>
    ),
  };

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <PageStack header={header}>
        <View className="flex-1 bg-surface-grouped" testID="mobile-queue-screen">
          {isDone ? (
            <View
              testID="queue-done-panel"
              className="flex-1 items-center justify-center gap-3 px-6"
            >
              <View className="h-14 w-14 items-center justify-center rounded-full bg-status-done-dim">
                <Icon accessible={false} name="checkmark" size={26} color={colors.statusDone} />
              </View>
              <Text className="text-title-lg font-semibold text-fg">All done</Text>
              <Text className="text-center text-body text-fg-muted">
                {`Replied to ${handledCount} ${handledCount === 1 ? "request" : "requests"}; agents have resumed.`}
              </Text>
              <View className="mt-2">
                <Button variant="primary" testID="queue-back-inbox" onPress={onClose}>
                  Back to Inbox
                </Button>
              </View>
            </View>
          ) : (
            <ScrollView
              contentInsetAdjustmentBehavior="automatic"
              contentContainerClassName="gap-3 p-4 pb-10"
            >
              {notice !== null && (
                <Callout tone="warning" alert testID="queue-notice">
                  {notice}
                </Callout>
              )}

              {current.kind === "bot_task" && current.entry.pendingCard ? (
                <View className="gap-2.5" testID={`queue-bot-item-${current.entry.taskId}`}>
                  <View className="flex-row items-center gap-2 px-1">
                    <BotAvatar
                      seed={current.entry.botAvatar.seed}
                      tone={current.entry.botAvatar.tone}
                      size="sm"
                    />
                    <Text className="text-body font-semibold text-fg">{current.entry.botName}</Text>
                    <Text className="font-mono text-caption text-fg-subtle">
                      {`#${current.entry.taskNumber}`}
                    </Text>
                  </View>
                  <BotDecisionCard
                    card={current.entry.pendingCard}
                    currentDeviceLabel={mobileDeviceLabel().name}
                    timeLabel={`waiting ${formatBotRelativeTime(current.entry.since, now)}`}
                    pending={busy}
                    onAnswer={(answer) => void handleAnswerBot(current, answer)}
                    {...(onReplyBotCard && {
                      onReply: (text) => void onReplyBotCard(current.entry, text),
                    })}
                    {...(current.entry.terminalRef && {
                      onOpenTerminal: () => {
                        onClose();
                        onOpenTerminal(current.entry.terminalRef!, current.entry.title);
                      },
                    })}
                    {...(current.entry.pendingCard.kind === "delivery" &&
                      current.entry.pendingCard.payload.proofId &&
                      onOpenBotPreview && {
                        onOpenPreview: () => {
                          const proofId =
                            current.entry.pendingCard?.kind === "delivery"
                              ? current.entry.pendingCard.payload.proofId
                              : undefined;
                          if (!proofId) return;
                          void onOpenBotPreview(current.entry, proofId, false).then((res) => {
                            if (res.ok) {
                              setActivePreview({
                                environmentId: current.entry.environmentId,
                                grant: res,
                              });
                            } else setNotice(res.note ?? "Live preview is not ready.");
                          });
                        },
                        onWakePreview: () => {
                          const proofId =
                            current.entry.pendingCard?.kind === "delivery"
                              ? current.entry.pendingCard.payload.proofId
                              : undefined;
                          if (!proofId) return;
                          void onOpenBotPreview(current.entry, proofId, true).then((res) => {
                            if (res.ok) {
                              setActivePreview({
                                environmentId: current.entry.environmentId,
                                grant: res,
                              });
                            } else setNotice(res.note ?? "Live preview is not ready.");
                          });
                        },
                      })}
                    {...(current.entry.pendingCard.kind === "delivery" &&
                      current.entry.pendingCard.payload.proofId &&
                      onFetchBotDiff && {
                        onOpenFileDiff: (filePath) => {
                          const proofId =
                            current.entry.pendingCard?.kind === "delivery"
                              ? current.entry.pendingCard.payload.proofId
                              : undefined;
                          if (!proofId) return;
                          setDiffState({
                            visible: true,
                            loading: true,
                            ...(filePath !== undefined && { initialFilePath: filePath }),
                          });
                          void onFetchBotDiff(current.entry, proofId, filePath)
                            .then((data) =>
                              setDiffState({
                                visible: true,
                                loading: false,
                                data,
                                ...(filePath !== undefined && { initialFilePath: filePath }),
                              }),
                            )
                            .catch(() =>
                              setDiffState({
                                visible: true,
                                loading: false,
                                error: "Could not load diff.",
                              }),
                            );
                        },
                      })}
                    {...(current.entry.pendingCard.kind === "delivery" &&
                      current.entry.pendingCard.payload.media &&
                      current.entry.pendingCard.payload.media.length > 0 && {
                        onOpenMedia: (mediaId) => {
                          const card = current.entry.pendingCard;
                          if (card?.kind === "delivery" && card.payload.media) {
                            setMediaState({
                              title: card.payload.title,
                              media: card.payload.media,
                              initialMediaId: mediaId,
                            });
                          }
                        },
                      })}
                  />
                </View>
              ) : current.kind === "terminal" ? (
                <View
                  testID={`queue-terminal-item-${current.entry.reference.address}`}
                  className="gap-3 rounded-card border border-line-hair bg-surface-card p-4"
                >
                  <View className="flex-row items-center gap-2.5">
                    <InitialTile
                      letter={tileLetter(current.entry)}
                      tone={initialTileTone(tileName(current.entry))}
                    />
                    <View className="min-w-0 flex-1">
                      <Text numberOfLines={1} className="text-title font-semibold text-fg">
                        {current.entry.title}
                      </Text>
                      <Text numberOfLines={1} className="text-caption text-fg-subtle">
                        {current.entry.agent ?? "terminal"}
                      </Text>
                    </View>
                  </View>
                  <RequestCard
                    waitedSince={current.entry.since}
                    now={now}
                    question={current.entry.message ?? "Waiting for your reply"}
                    others={Math.max(0, orderedRemaining.length - 1)}
                    onKey={(key) => {
                      if (!onTerminalKey) {
                        onClose();
                        onOpenTerminal(current.entry.reference, current.entry.title);
                        return;
                      }
                      void onTerminalKey(current.entry, key).then(() => markHandled(current.id));
                    }}
                    onTerminal={() => {
                      onClose();
                      onOpenTerminal(current.entry.reference, current.entry.title);
                    }}
                    onInbox={onClose}
                  />
                </View>
              ) : null}

              <Text className="pt-2 text-center text-caption text-fg-subtle">
                Advances to the next after reply · swipe left or right just skips
              </Text>
            </ScrollView>
          )}

          <LivePreviewModal
            service={service}
            environmentId={activePreview?.environmentId}
            grant={activePreview?.grant}
            onClose={() => setActivePreview(undefined)}
          />
          <ProofDiffModal
            visible={diffState.visible}
            loading={diffState.loading}
            data={diffState.data}
            initialFilePath={diffState.initialFilePath}
            error={diffState.error}
            onClose={() => setDiffState({ visible: false, loading: false })}
          />
          <ProofMediaModal
            visible={mediaState !== undefined}
            title={mediaState?.title ?? ""}
            media={mediaState?.media ?? []}
            initialMediaId={mediaState?.initialMediaId}
            onClose={() => setMediaState(undefined)}
          />
        </View>
      </PageStack>
    </Modal>
  );
}

const styles = StyleSheet.create({
  dot: {
    height: 6,
    borderRadius: 3,
  },
});
