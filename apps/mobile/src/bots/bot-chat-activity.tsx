// Bot chat activity blocks: collapsed work summaries with delegated-answer correction (Decisions 0050, 0051).
import type { BotConversationStore } from "@sigo/bots/client";
import type { BotActivityEntry } from "@sigo/bots/contract";
import { useBotLiveActivity } from "@sigo/bots/headless";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Icon, SkeletonBlocks } from "../ui/index.ts";

function formatActivityEntryLabel(entry: BotActivityEntry): string {
  if (entry.kind === "delegated_answer") {
    return `Answered #${entry.taskNumber}: ${entry.answer}`;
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

interface ActivityCorrection {
  readonly onCorrectDelegated: (delegatedAnswerId: string, correction: string) => Promise<void>;
}

export function BotLiveActivity({
  conversation,
  turnId,
  onCorrectDelegated,
}: ActivityCorrection & {
  readonly conversation: BotConversationStore;
  readonly turnId: string;
}) {
  const { visible, label, entries } = useBotLiveActivity(conversation, turnId);
  return visible ? (
    <ActivitySummaryBlock
      id={turnId}
      label={label}
      entries={entries}
      live
      onCorrectDelegated={onCorrectDelegated}
    />
  ) : null;
}

export function ActivitySummaryBlock({
  id,
  label,
  entries,
  live = false,
  onCorrectDelegated,
}: ActivityCorrection & {
  readonly id: string;
  readonly label: string;
  readonly entries: readonly BotActivityEntry[];
  readonly live?: boolean;
}) {
  const colors = useThemeColors();
  const [expanded, setExpanded] = useState(false);
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [correctionDraft, setCorrectionDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // Work in progress can gain steps while it is open; finished work without any has nothing to open.
  const expandable = live || entries.length > 0;

  async function submitCorrection(delegatedAnswerId: string) {
    const trimmed = correctionDraft.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setFailed(false);
    try {
      await onCorrectDelegated(delegatedAnswerId, trimmed);
      setCorrectingId(null);
      setCorrectionDraft("");
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <View testID={`bot-activity-${id}`} className="gap-2">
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
          <SkeletonBlocks>
            <View className="size-1.5 rounded-full bg-fg-muted" />
          </SkeletonBlocks>
        ) : (
          <Icon accessible={false} name="time-outline" size={14} color={colors.fgSubtle} />
        )}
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
                <View className="flex-row items-start justify-between gap-2">
                  <Text className="flex-1 text-label text-fg-muted">
                    {formatActivityEntryLabel(entry)}
                  </Text>
                  {entry.kind === "delegated_answer" && (
                    <Pressable
                      testID={`bot-delegated-correct-${entry.delegatedAnswerId}`}
                      accessibilityRole="button"
                      onPress={() => {
                        setFailed(false);
                        setCorrectingId((current) =>
                          current === entry.delegatedAnswerId ? null : entry.delegatedAnswerId,
                        );
                      }}
                    >
                      <Text className="text-label font-medium text-accent underline">Correct</Text>
                    </Pressable>
                  )}
                </View>
                {detail !== undefined && (
                  <Text className="text-caption text-fg-subtle">{detail}</Text>
                )}
                {entry.kind === "delegated_answer" && correctingId === entry.delegatedAnswerId && (
                  <View className="mt-1 gap-2 rounded-xl bg-surface-card-dim p-2.5">
                    <TextInput
                      testID={`bot-delegated-input-${entry.delegatedAnswerId}`}
                      value={correctionDraft}
                      onChangeText={setCorrectionDraft}
                      placeholder="Send the right answer to the Bot…"
                      placeholderTextColor={colors.fgSubtle}
                      className="min-h-[36px] rounded-lg bg-surface-card px-2.5 py-1.5 text-body text-fg"
                    />
                    {failed && (
                      <Callout
                        tone="destructive"
                        alert
                        testID={`bot-delegated-error-${entry.delegatedAnswerId}`}
                      >
                        Could not send the correction. Check the connection to this Bot and try
                        again.
                      </Callout>
                    )}
                    <View className="flex-row justify-end gap-2">
                      <Button size="small" variant="ghost" onPress={() => setCorrectingId(null)}>
                        Cancel
                      </Button>
                      <Button
                        size="small"
                        variant="primary"
                        disabled={saving || correctionDraft.trim().length === 0}
                        testID={`bot-delegated-submit-${entry.delegatedAnswerId}`}
                        onPress={() => void submitCorrection(entry.delegatedAnswerId)}
                      >
                        Send correction
                      </Button>
                    </View>
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}
