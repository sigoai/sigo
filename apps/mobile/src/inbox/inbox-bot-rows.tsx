// Mobile Inbox Bot task cards (Decision 0049, 0053, 0057).
// Question cards expose inline quick option buttons directly; Guardrail and Delivery cards expose ONLY "View"
// so high-risk approvals always require opening the full-screen Decision card page (page=card), with zero swipe-to-approve.
import {
  formatBotRelativeTime,
  formatTaskWaitingTag,
  type BotDecisionAnswer,
  type BotTaskInboxEntry,
} from "@sigo/bots/contract";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { SelectedBotRef } from "../bots/bots-list-screen.tsx";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  BotAvatar,
  Button,
  Callout,
  ListSectionHeader,
  StatusDot,
  SwipeActions,
  Tag,
  type SwipeAction,
} from "../ui/index.ts";

export interface BotInboxRowHandlers {
  readonly now: number;
  readonly mutedBotKeys: ReadonlySet<string>;
  readonly onOpenBot: (ref: SelectedBotRef) => void;
  readonly onViewCard: (entry: BotTaskInboxEntry) => void;
  readonly onAnswerQuestion: (
    entry: BotTaskInboxEntry,
    answer: BotDecisionAnswer,
  ) => Promise<{ ok: boolean; reason?: string; answeredBy?: string }>;
  readonly onToggleMuteBot: (environmentId: string, botId: string) => void;
}

function inboxEntrySummary(entry: BotTaskInboxEntry): string | undefined {
  const card = entry.pendingCard;
  if (card) {
    switch (card.kind) {
      case "question":
        return card.payload.prompt;
      case "guardrail":
        return card.payload.ruleLabel;
      case "delivery":
        return card.payload.summary[0] ?? card.payload.title;
      case "error":
        return card.payload.summary;
      case "setting":
        return card.payload.prompt;
    }
  }
  if (entry.status === "waiting") {
    return formatTaskWaitingTag(entry.waitingReason);
  }
  return undefined;
}

function BotTaskNeedsYouCard({
  entry,
  handlers,
}: {
  readonly entry: BotTaskInboxEntry;
  readonly handlers: BotInboxRowHandlers;
}) {
  const colors = useThemeColors();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const card = entry.pendingCard;
  const isQuestion = card?.kind === "question" && card.status === "pending";
  const isHighRisk = card?.kind === "guardrail" || card?.kind === "delivery";
  const prefKey = `${entry.environmentId}:${entry.botId}`;
  const isMuted = handlers.mutedBotKeys.has(prefKey);

  // Harmless swipe action ONLY: Mute / Unmute Bot. Never approve via swipe (Decision 0014 & 0053).
  const swipeActions: SwipeAction<"mute">[] = [
    {
      key: "mute",
      label: isMuted ? "Unmute" : "Mute",
      icon: isMuted ? "notifications-outline" : "notifications-off-outline",
      tone: "neutral",
      onPress: () => handlers.onToggleMuteBot(entry.environmentId, entry.botId),
    },
  ];

  async function selectOption(optionKey: string, label: string) {
    if (busyKey !== null) return;
    setBusyKey(optionKey);
    setFeedback(null);
    try {
      const result = await handlers.onAnswerQuestion(entry, {
        kind: "option",
        optionKey,
        label,
      });
      if (!result.ok) {
        setFeedback(
          result.reason === "expired"
            ? "This question has expired."
            : result.answeredBy
              ? `Already handled on ${result.answeredBy}.`
              : "Already handled on another device.",
        );
      }
    } catch {
      setFeedback("Could not send reply. Please check your connection.");
    } finally {
      setBusyKey(null);
    }
  }

  const kindTag =
    card?.kind === "guardrail"
      ? { label: "Guardrail", tone: "warning" as const }
      : card?.kind === "delivery"
        ? { label: "Awaiting review", tone: "warning" as const }
        : card?.kind === "error"
          ? { label: "Failed", tone: "destructive" as const }
          : { label: "Question", tone: "warning" as const };

  return (
    <SwipeActions actions={swipeActions} testID={`inbox-bot-swipe-${entry.taskId}`}>
      <View
        testID={`inbox-bot-card-${entry.taskId}`}
        style={[
          styles.card,
          {
            backgroundColor: colors.surfaceCard,
            borderColor: colors.statusAttentionRing,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${entry.botName}, #${entry.taskNumber} ${entry.title}, ${kindTag.label}`}
          onPress={() => (card ? handlers.onViewCard(entry) : handlers.onOpenBot(entry))}
          className="gap-2"
        >
          <View className="flex-row items-center gap-2.5">
            <BotAvatar seed={entry.botAvatar.seed} tone={entry.botAvatar.tone} size="sm" />
            <View className="min-w-0 flex-1 gap-0.5">
              <View className="flex-row items-center gap-1.5">
                <Text numberOfLines={1} className="min-w-0 flex-1 text-title font-semibold text-fg">
                  {`#${entry.taskNumber} ${entry.title}`}
                </Text>
                <StatusDot status="attention" />
                <Text className="shrink-0 text-label font-semibold text-status-attention">
                  {formatBotRelativeTime(entry.since, handlers.now)}
                </Text>
              </View>
              <View className="flex-row items-center gap-1.5">
                <Tag tone={kindTag.tone}>{kindTag.label}</Tag>
                <Text numberOfLines={1} className="shrink text-label text-fg-subtle">
                  {entry.botName}
                </Text>
              </View>
            </View>
          </View>

          {(() => {
            const summary = inboxEntrySummary(entry);
            return summary !== undefined ? (
              <Text numberOfLines={3} className="text-body text-fg">
                {isQuestion ? `? ${summary}` : summary}
              </Text>
            ) : null;
          })()}
        </Pressable>

        {feedback !== null && (
          <Callout tone="warning" alert testID={`inbox-bot-feedback-${entry.taskId}`}>
            {feedback}
          </Callout>
        )}

        {/* Question cards expose inline quick option replies directly in Inbox (Decision 0053) */}
        {/* `Other` takes a typed reply, given on the card itself. */}
        {isQuestion && card.payload.options.some((option) => !option.typed) && (
          <View testID={`inbox-bot-options-${entry.taskId}`} className="gap-1.5 pt-1">
            {card.payload.options
              .filter((option) => !option.typed)
              .map((option) => (
                <Pressable
                  key={option.key}
                  testID={`inbox-bot-option-${entry.taskId}-${option.key}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${option.key} ${option.label}`}
                  disabled={busyKey !== null}
                  onPress={() => void selectOption(option.key, option.label)}
                  style={[styles.optionBtn, { backgroundColor: colors.fillKey }]}
                >
                  <Text className="font-mono text-label text-fg-subtle">{option.key}</Text>
                  <Text numberOfLines={1} className="min-w-0 flex-1 text-body font-medium text-fg">
                    {option.label}
                  </Text>
                </Pressable>
              ))}
          </View>
        )}

        {/* Guardrail & Delivery cards expose ONLY "View" in Inbox — approval requires full-screen page=card */}
        {(isHighRisk || card?.kind === "error") && (
          <View className="flex-row justify-end pt-1">
            <Button
              size="small"
              variant="secondary"
              testID={`inbox-bot-view-${entry.taskId}`}
              onPress={() => handlers.onViewCard(entry)}
            >
              View
            </Button>
          </View>
        )}
      </View>
    </SwipeActions>
  );
}

function BotTaskCompactRow({
  entry,
  handlers,
}: {
  readonly entry: BotTaskInboxEntry;
  readonly handlers: BotInboxRowHandlers;
}) {
  const colors = useThemeColors();
  const status = entry.inboxGroup === "active" ? "active" : "done";
  return (
    <Pressable
      testID={`inbox-bot-row-${entry.taskId}`}
      accessibilityRole="button"
      accessibilityLabel={`${entry.botName}, #${entry.taskNumber} ${entry.title}`}
      onPress={() => handlers.onOpenBot({ environmentId: entry.environmentId, botId: entry.botId })}
      style={[styles.compactRow, { backgroundColor: colors.surfaceCard }]}
    >
      <BotAvatar seed={entry.botAvatar.seed} tone={entry.botAvatar.tone} size="sm" />
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-1.5">
          <Text numberOfLines={1} className="min-w-0 flex-1 text-body font-semibold text-fg">
            {`#${entry.taskNumber} ${entry.title}`}
          </Text>
          <StatusDot status={status} size="sm" />
          <Text className="shrink-0 text-label text-fg-subtle">
            {formatBotRelativeTime(entry.since, handlers.now)}
          </Text>
        </View>
        <Text numberOfLines={1} className="text-label text-fg-subtle">
          {[entry.botName, inboxEntrySummary(entry)].filter(Boolean).join(" · ")}
        </Text>
      </View>
    </Pressable>
  );
}

/** Projects BotTasks into mobile Inbox sections (Needs you, In progress, Done). */
export function BotInboxSections({
  entries,
  handlers,
}: {
  readonly entries: readonly BotTaskInboxEntry[];
  readonly handlers: BotInboxRowHandlers;
}) {
  if (entries.length === 0) return null;
  const attention = entries.filter((item) => item.inboxGroup === "attention");
  const active = entries.filter((item) => item.inboxGroup === "active");
  const done = entries.filter((item) => item.inboxGroup === "done");

  return (
    <View testID="inbox-bot-sections" className="gap-2">
      {attention.length > 0 && (
        <View testID="inbox-bot-group-attention">
          <ListSectionHeader label="Bots · Needs you" count={attention.length} />
          <View className="gap-2">
            {attention.map((entry) => (
              <BotTaskNeedsYouCard key={entry.taskId} entry={entry} handlers={handlers} />
            ))}
          </View>
        </View>
      )}
      {active.length > 0 && (
        <View testID="inbox-bot-group-active">
          <ListSectionHeader label="Bots · In progress" count={active.length} />
          <View className="gap-1.5 px-4">
            {active.map((entry) => (
              <BotTaskCompactRow key={entry.taskId} entry={entry} handlers={handlers} />
            ))}
          </View>
        </View>
      )}
      {done.length > 0 && (
        <View testID="inbox-bot-group-done">
          <ListSectionHeader label="Bots · Done" count={done.length} />
          <View className="gap-1.5 px-4">
            {done.map((entry) => (
              <BotTaskCompactRow key={entry.taskId} entry={entry} handlers={handlers} />
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 16,
    borderRadius: 20,
    borderWidth: 1,
    padding: 14,
    gap: 8,
  },
  optionBtn: {
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  compactRow: {
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
});
