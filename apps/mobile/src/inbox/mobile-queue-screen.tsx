// Mobile "Handle one by one" Queue Mode screen (board IOSQueue; Decision 0053 & 0057).
// Includes both BotTasks (DecisionCards) and terminal Needs you entries sequentially.
// Skip leaves an item for later; Guardrail and Delivery cards require explicit button approval after inspection.
import type {
  BotDecisionAnswer,
  BotTaskInboxEntry,
  GetProofDiffResponse,
} from "@sigo/bots/contract";
import type { InboxEntry, QuickReplyKey, TerminalReference } from "@sigo/terminals/contract";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import {
  DECISION_NOT_SENT,
  PREVIEW_NOT_OPENED,
  REPLY_NOT_SENT,
} from "../bots/bot-delivery-copy.ts";
import {
  LivePreviewModal,
  ProofDiffModal,
  ProofMediaModal,
  type ActiveLivePreviewGrant,
} from "../bots/live-preview-sheet.tsx";
import { backItem, type PageHeader } from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { ScreenModal } from "../page-header/screen-modal.tsx";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Icon } from "../ui/index.ts";
import { cardReplyProblem, type CardReplyOutcome } from "./card-reply.ts";
import {
  QueueBotItem,
  QueueTerminalItem,
  buildMobileQueueItems,
  queueReplyKey,
  type MobileQueueItem,
  type QueueMediaRequest,
} from "./mobile-queue-items.tsx";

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
  /** Sends one key to the terminal that asks; anything but `sent` keeps the item and shows why. */
  readonly onTerminalKey?:
    | ((entry: InboxEntry, key: QuickReplyKey) => Promise<CardReplyOutcome>)
    | undefined;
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
  const [mediaState, setMediaState] = useState<QueueMediaRequest>();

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
  ): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setNotice(null);
    try {
      const res = await onAnswerBotCard(item.entry, answer);
      if (res.ok) {
        markHandled(item.id);
        return true;
      }
      if (res.reason === "already_settled" || res.reason === "conflict") {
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
      setNotice(DECISION_NOT_SENT);
    } finally {
      setBusy(false);
    }
    return false;
  }

  async function handleReplyBot(
    item: Extract<MobileQueueItem, { kind: "bot_task" }>,
    send: (entry: BotTaskInboxEntry, text: string) => Promise<void>,
    text: string,
  ): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setNotice(null);
    try {
      await send(item.entry, text);
      markHandled(item.id);
      return true;
    } catch {
      setNotice(REPLY_NOT_SENT);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleTerminalKey(
    item: Extract<MobileQueueItem, { kind: "terminal" }>,
    pressed: string,
  ) {
    const key = queueReplyKey(pressed);
    if (!onTerminalKey || !key) {
      openTerminal(item.entry.reference, item.entry.title);
      return;
    }
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const outcome = await onTerminalKey(item.entry, key);
      if (outcome.kind === "sent") markHandled(item.id);
      else setNotice(cardReplyProblem(outcome));
    } finally {
      setBusy(false);
    }
  }

  async function openPreview(entry: BotTaskInboxEntry, proofId: string, wake: boolean) {
    if (!onOpenBotPreview) return;
    setNotice(null);
    try {
      const res = await onOpenBotPreview(entry, proofId, wake);
      if (res.ok) setActivePreview({ environmentId: entry.environmentId, grant: res });
      else setNotice(res.note ?? "Live preview is not ready.");
    } catch {
      setNotice(PREVIEW_NOT_OPENED);
    }
  }

  function openFileDiff(entry: BotTaskInboxEntry, proofId: string, filePath?: string) {
    if (!onFetchBotDiff) return;
    const initial = filePath !== undefined ? { initialFilePath: filePath } : {};
    setDiffState({ visible: true, loading: true, ...initial });
    void onFetchBotDiff(entry, proofId, filePath)
      .then((data) => setDiffState({ visible: true, loading: false, data, ...initial }))
      .catch(() => setDiffState({ visible: true, loading: false, error: "Could not load diff." }));
  }

  function openTerminal(reference: TerminalReference, title: string) {
    onClose();
    onOpenTerminal(reference, title);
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

  // Native pinned bar (IOSQueue, design decision 0126): the queue stays a full-screen Modal (orchestrator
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
    <ScreenModal
      screenId="mobile-queue-modal"
      presentation="fullScreenModal"
      gestureEnabled={false}
      onDismiss={onClose}
    >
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

              {current.kind === "bot_task" ? (
                <QueueBotItem
                  entry={current.entry}
                  now={now}
                  busy={busy}
                  onAnswer={(answer) => handleAnswerBot(current, answer)}
                  {...(onReplyBotCard && {
                    onReply: (text: string) => handleReplyBot(current, onReplyBotCard, text),
                  })}
                  onOpenTerminal={(reference) =>
                    openTerminal(
                      {
                        environmentId: reference.environmentId,
                        coreId: reference.coreId,
                        terminalId: reference.address,
                      },
                      current.entry.title,
                    )
                  }
                  {...(onOpenBotPreview && {
                    onOpenPreview: (proofId: string, wake: boolean) =>
                      void openPreview(current.entry, proofId, wake),
                  })}
                  {...(onFetchBotDiff && {
                    onOpenFileDiff: (proofId: string, filePath?: string) =>
                      openFileDiff(current.entry, proofId, filePath),
                  })}
                  onOpenMedia={setMediaState}
                />
              ) : (
                <QueueTerminalItem
                  entry={current.entry}
                  now={now}
                  others={Math.max(0, orderedRemaining.length - 1)}
                  onKey={(key) => void handleTerminalKey(current, key)}
                  onOpenTerminal={() => openTerminal(current.entry.reference, current.entry.title)}
                  onInbox={onClose}
                />
              )}

              {orderedRemaining.length > 1 && (
                <Text className="pt-2 text-center text-caption text-fg-subtle">
                  Advances to the next after reply · Skip leaves this one for later
                </Text>
              )}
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
    </ScreenModal>
  );
}

const styles = StyleSheet.create({
  dot: {
    height: 6,
    borderRadius: 3,
  },
});
