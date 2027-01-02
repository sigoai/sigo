// Bot chat activity blocks: collapsed work summaries (Decisions 0050, 0051).
import type { BotConversationStore } from "@sigo/bots/client";
import {
  botStepTime,
  memoryReceiptText,
  type BotActivityEntry,
  type BotNow,
} from "@sigo/bots/contract";
import { useBotNow } from "@sigo/bots/headless";
import { useElapsed } from "@sigo/conversations/headless";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, WorkingText } from "../ui/index.ts";

/** Answers from before Local Tasks are history here; newer ones have a card of their own. */
function formatActivityEntryLabel(entry: BotActivityEntry): string {
  if (entry.kind === "delegated_answer") {
    return `Answered automatically: ${entry.answer}`;
  }
  return entry.kind === "memory_receipt" ? memoryReceiptText(entry) : entry.summary;
}

function formatActivityEntryDetail(entry: BotActivityEntry): string | undefined {
  if (entry.kind === "delegated_answer") {
    return entry.corrected
      ? `Corrected: ${entry.correctionText ?? ""}`
      : `Question: ${entry.question}`;
  }
  return undefined;
}

/** What the Bot does now (BotReply `state=thinking|step|stepLong`). Nothing of it is left behind. */
export function BotLiveActivity({
  conversation,
  turnId,
}: {
  readonly conversation: BotConversationStore;
  readonly turnId: string;
}) {
  const now = useBotNow(conversation, turnId);
  return now ? <BotNowLine {...now} /> : null;
}

export function BotNowLine({ words, since }: BotNow) {
  return (
    <View
      testID="bot-now"
      accessible
      accessibilityLabel={words}
      accessibilityLiveRegion="polite"
      className="flex-row items-center gap-[8px] px-[16px]"
    >
      <WorkingText>{words}</WorkingText>
      {since !== undefined && <BotStepTime since={since} />}
    </View>
  );
}

function BotStepTime({ since }: { readonly since: number }) {
  const time = botStepTime(useElapsed(since, 0));
  return time && <Text className="text-body tabular-nums text-fg-muted">{time}</Text>;
}

export function ActivitySummaryBlock({
  id,
  label,
  entries,
}: {
  readonly id: string;
  readonly label: string;
  readonly entries: readonly BotActivityEntry[];
}) {
  const colors = useThemeColors();
  const [expanded, setExpanded] = useState(false);
  const expandable = entries.length > 0;

  return (
    <View testID={`bot-activity-${id}`} className="gap-2 px-[16px]">
      <Pressable
        testID={`bot-activity-toggle-${id}`}
        accessibilityRole={expandable ? "button" : undefined}
        accessibilityLabel={label}
        accessibilityState={expandable ? { expanded } : {}}
        disabled={!expandable}
        onPress={() => setExpanded((current) => !current)}
        className="min-h-[32px] flex-row items-center gap-1.5 self-start"
      >
        <Icon accessible={false} name="time-outline" size={14} color={colors.fgSubtle} />
        <Text className="text-body text-fg-subtle">{label}</Text>
        {expandable && (
          <Icon
            accessible={false}
            name={expanded ? "chevron-down" : "chevron-forward"}
            size={12}
            color={colors.fgSubtle}
          />
        )}
      </Pressable>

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
