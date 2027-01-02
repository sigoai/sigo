// Bot chat activity blocks: collapsed work summaries (Decisions 0050, 0051).
import type { BotConversationStore } from "@sigo/bots/client";
import type { BotActivityEntry, BotSummary } from "@sigo/bots/contract";
import { useBotLiveActivity } from "@sigo/bots/headless";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { motionDurations } from "../ui/foundation/motionTokens.ts";
import { BotAvatar, Icon, WorkingText } from "../ui/index.ts";

const WORDS_IN = FadeIn.duration(motionDurations.words);

/** Answers from before Local Tasks are history here; newer ones have a card of their own. */
function formatActivityEntryLabel(entry: BotActivityEntry): string {
  if (entry.kind === "delegated_answer") {
    return `Answered automatically: ${entry.answer}`;
  }
  return entry.summary;
}

function formatActivityEntryDetail(entry: BotActivityEntry): string | undefined {
  if (entry.kind === "delegated_answer") {
    return entry.corrected
      ? `Corrected: ${entry.correctionText ?? ""}`
      : `Question: ${entry.question}`;
  }
  if (entry.kind === "memory_receipt") {
    return entry.addedLine;
  }
  return undefined;
}

/** What the Bot does now, the last line of its chat. It leaves while the reply is being written (decision 0279). */
export function BotLiveActivity({
  avatar,
  conversation,
  turnId,
}: {
  readonly avatar: BotSummary["avatar"] | undefined;
  readonly conversation: BotConversationStore;
  readonly turnId: string;
}) {
  const { visible, writing, label, entries } = useBotLiveActivity(conversation, turnId);
  return visible && !writing ? (
    <ActivitySummaryBlock id={turnId} label={label} entries={entries} avatar={avatar} live />
  ) : null;
}

export function ActivitySummaryBlock({
  id,
  label,
  entries,
  avatar,
  live = false,
}: {
  readonly id: string;
  readonly label: string;
  readonly entries: readonly BotActivityEntry[];
  /** The mark of the Bot that works, which moves. */
  readonly avatar?: BotSummary["avatar"] | undefined;
  readonly live?: boolean;
}) {
  const colors = useThemeColors();
  const [expanded, setExpanded] = useState(false);
  // Work in progress can gain steps while it is open; finished work without any has nothing to open.
  const expandable = live || entries.length > 0;

  return (
    <View testID={`bot-activity-${id}`} className={`gap-2 ${avatar ? "px-[4px]" : "px-[16px]"}`}>
      <Pressable
        testID={`bot-activity-toggle-${id}`}
        accessibilityRole={expandable ? "button" : undefined}
        accessibilityLabel={label}
        accessibilityState={expandable ? { expanded } : {}}
        disabled={!expandable}
        onPress={() => setExpanded((current) => !current)}
        className="min-h-[32px] flex-row items-center gap-1.5 self-start"
      >
        {live ? (
          <>
            {avatar && (
              <View className="mr-[4px]">
                <BotAvatar seed={avatar.seed} tone={avatar.tone} size="sm" working />
              </View>
            )}
            <Animated.View key={label} entering={WORDS_IN} className="shrink">
              <WorkingText>{label}</WorkingText>
            </Animated.View>
          </>
        ) : (
          <>
            <Icon accessible={false} name="time-outline" size={14} color={colors.fgSubtle} />
            <Text className="text-body text-fg-subtle">{label}</Text>
          </>
        )}
        {expandable && (
          <Icon
            accessible={false}
            name={expanded ? "chevron-down" : "chevron-forward"}
            size={12}
            color={colors.fgSubtle}
          />
        )}
      </Pressable>

      {expanded && entries.length === 0 && live && (
        <Text testID={`bot-activity-empty-${id}`} className="text-label text-fg-subtle">
          No steps to show yet.
        </Text>
      )}
      {expanded && entries.length > 0 && (
        <View
          testID={`bot-activity-entries-${id}`}
          className="gap-2 rounded-card border border-line-hair bg-surface-card p-3"
        >
          {entries.map((entry: BotActivityEntry) => {
            const detail = formatActivityEntryDetail(entry);
            return (
              <View key={entry.id} className="gap-1">
                <Text className="text-label text-fg-muted">{formatActivityEntryLabel(entry)}</Text>
                {detail !== undefined && (
                  <Text className="text-caption text-fg-subtle">{detail}</Text>
                )}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}
