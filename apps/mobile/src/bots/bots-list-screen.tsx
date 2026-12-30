// Mobile Bots chat list (IOSBotsList on iOS + Material 3 equivalent on Android) under a pinned native bar (decision 0126) and compact iPad sidebar Bots section (Decisions 0051, 0053).
// Left swipe offers harmless Mute and Pin actions only (Decision 0014); tapping a row opens the full-screen BotConversation.
import { formatBotRelativeTime } from "@sigo/bots/contract";
import type { BotListStatus } from "@sigo/bots/headless";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { PageStack } from "../page-header/page-stack.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  BotAvatar,
  Button,
  EmptyState,
  Icon,
  SwipeActions,
  unreadLabel,
  type SwipeAction,
} from "../ui/index.ts";
import {
  buildMobileBotRows,
  type AccountBotEntry,
  type BotListPreferences,
  type MobileBotRowModel,
} from "./bot-preferences.ts";
import { BotsListNotice } from "./bots-list-notice.tsx";

export interface SelectedBotRef {
  readonly outsideId?: string;
  readonly environmentId: string;
  readonly botId: string;
}

function swipeActionsFor(
  row: MobileBotRowModel,
  onToggleMute: (environmentId: string, botId: string) => void,
  onTogglePin: (environmentId: string, botId: string) => void,
): SwipeAction<"mute" | "pin">[] {
  return [
    {
      key: "pin",
      label: row.pinned ? "Unpin" : "Pin",
      icon: row.pinned ? "pin" : "pin-outline",
      tone: "primary",
      onPress: () => onTogglePin(row.entry.environmentId, row.entry.bot.id),
    },
    {
      key: "mute",
      label: row.muted ? "Unmute" : "Mute",
      icon: row.muted ? "notifications-outline" : "notifications-off-outline",
      tone: "neutral",
      onPress: () => onToggleMute(row.entry.environmentId, row.entry.bot.id),
    },
  ];
}

export function BotsListScreen({
  entries,
  prefs,
  now,
  status,
  onRetry,
  onOpenBot,
  onNewBot,
  onToggleMute,
  onTogglePin,
}: {
  readonly entries: readonly AccountBotEntry[];
  readonly prefs: BotListPreferences;
  readonly now: number;
  readonly status: BotListStatus;
  readonly onRetry: () => void;
  readonly onOpenBot: (ref: SelectedBotRef) => void;
  readonly onNewBot: () => void;
  readonly onToggleMute: (environmentId: string, botId: string) => void;
  readonly onTogglePin: (environmentId: string, botId: string) => void;
}) {
  const colors = useThemeColors();
  const platform = useMobilePlatform();
  const { scrolled, scrollProps } = usePageScrolled();
  const rows = buildMobileBotRows(entries, prefs);
  const isIos = platform === "ios";

  return (
    <PageStack
      header={{
        title: "Bots",
        titleMode: "large",
        right: [
          {
            kind: "button",
            icon: "add",
            accessibilityLabel: "New Bot",
            testID: "bots-new-button",
            onPress: onNewBot,
          },
        ],
        scrolled,
      }}
    >
      <ScrollView
        testID="bots-list-screen"
        {...scrollProps}
        contentContainerStyle={{ paddingBottom: 24 }}
        className={isIos ? "flex-1 bg-surface-grouped" : "flex-1 bg-surface-canvas"}
      >
        {rows.length === 0 && status !== "ready" ? (
          <View className="px-4 pt-4">
            <BotsListNotice status={status} onRetry={onRetry} />
          </View>
        ) : rows.length === 0 ? (
          <View testID="bots-empty-state" className="px-6 pt-8">
            <EmptyState
              icon="sparkles-outline"
              title="No Bots yet"
              text="Create a Bot to handle issues, alerts, or PR reviews while you are away."
            />
            <View className="mt-4 items-center">
              <Button variant="primary" testID="bots-empty-new-button" onPress={onNewBot}>
                New Bot
              </Button>
            </View>
          </View>
        ) : (
          <View
            testID="bots-list-card"
            style={[
              styles.listCard,
              {
                borderRadius: isIos ? 20 : 16,
                backgroundColor: colors.surfaceCard,
              },
            ]}
          >
            {rows.map((row, index) => {
              const actions = swipeActionsFor(row, onToggleMute, onTogglePin);
              const relTime = formatBotRelativeTime(row.entry.bot.lastActivityAt, now);
              return (
                <View
                  key={row.key}
                  style={
                    index > 0
                      ? {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: colors.lineHair,
                        }
                      : undefined
                  }
                >
                  <SwipeActions actions={actions} testID={`bot-row-swipe-${row.entry.bot.id}`}>
                    <Pressable
                      testID={`bot-row-${row.entry.bot.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={[
                        row.entry.bot.name,
                        row.subtitle,
                        row.pendingCount > 0 ? `${row.pendingCount} items need you` : "",
                        unreadLabel(row.entry.bot.unread),
                        row.pinned ? "Pinned" : "",
                        row.muted ? "Muted" : "",
                      ]
                        .filter(Boolean)
                        .join(", ")}
                      accessibilityActions={actions.map((action) => ({
                        name: action.key,
                        label: action.label,
                      }))}
                      onAccessibilityAction={({ nativeEvent }) => {
                        actions.find((action) => action.key === nativeEvent.actionName)?.onPress();
                      }}
                      onPress={() =>
                        onOpenBot({
                          environmentId: row.entry.environmentId,
                          botId: row.entry.bot.id,
                        })
                      }
                      style={[styles.row, { backgroundColor: colors.surfaceCard }]}
                    >
                      <BotAvatar
                        seed={row.entry.bot.avatar.seed}
                        tone={row.entry.bot.avatar.tone}
                        size="md"
                        muted={row.desaturated}
                      />
                      <View className="min-w-0 flex-1 gap-0.5">
                        <View className="flex-row items-center gap-2">
                          {/* One of its conversations is not read: a weight here, and no dot (0009). */}
                          <Text
                            testID={`bot-row-name-${row.entry.bot.id}`}
                            numberOfLines={1}
                            className={`min-w-0 flex-1 text-title ${row.entry.bot.unread ? "font-bold" : "font-medium"} ${
                              row.desaturated ? "text-fg-subtle" : "text-fg"
                            }`}
                          >
                            {row.entry.bot.name}
                          </Text>
                          {row.pinned && (
                            <Icon accessible={false} name="pin" size={12} color={colors.fgSubtle} />
                          )}
                          {row.muted && (
                            <Icon
                              accessible={false}
                              name="notifications-off-outline"
                              size={12}
                              color={colors.fgSubtle}
                            />
                          )}
                          <Text className="shrink-0 text-label text-fg-subtle">{relTime}</Text>
                        </View>
                        <View className="flex-row items-center gap-2">
                          <Text
                            numberOfLines={1}
                            className="min-w-0 flex-1 text-body text-fg-subtle"
                          >
                            {row.subtitle}
                          </Text>
                          {row.pendingCount > 0 && (
                            <View
                              testID={`bot-row-count-${row.entry.bot.id}`}
                              className="min-w-[22px] items-center justify-center rounded-full bg-status-attention px-1.5 py-0.5"
                            >
                              <Text className="text-caption font-semibold text-surface-canvas">
                                {row.pendingCount}
                              </Text>
                            </View>
                          )}
                        </View>
                      </View>
                    </Pressable>
                  </SwipeActions>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
    </PageStack>
  );
}

/**
 * Compact collapsible Bots section for the iPad split sidebar (`IPadSplit`, Decisions 0051 & 0053).
 * Single-line 34pt rows with 22pt halftone avatar, Bot name, and right-aligned time or amber pending count.
 */
export function BotsSidebarSection({
  entries,
  prefs,
  now,
  status,
  onRetry,
  selected,
  onSelectBot,
  onNewBot,
}: {
  readonly entries: readonly AccountBotEntry[];
  readonly prefs: BotListPreferences;
  readonly now: number;
  readonly status: BotListStatus;
  readonly onRetry: () => void;
  readonly selected: SelectedBotRef | undefined;
  readonly onSelectBot: (ref: SelectedBotRef) => void;
  readonly onNewBot: () => void;
}) {
  const colors = useThemeColors();
  const [open, setOpen] = useState(true);
  const rows = buildMobileBotRows(entries, prefs);

  return (
    <View testID="sidebar-bots-section" className="pb-1">
      <View className="flex-row items-center px-4 pb-1 pt-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Bots"
          accessibilityState={{ expanded: open }}
          testID="sidebar-bots-toggle"
          onPress={() => setOpen((current) => !current)}
          className="flex-1 flex-row items-center gap-1.5 py-1"
        >
          <Icon
            accessible={false}
            name={open ? "chevron-down" : "chevron-forward"}
            size={12}
            color={colors.fgSubtle}
          />
          <Text className="text-label font-semibold text-fg-muted">Bots</Text>
        </Pressable>
        <Pressable
          testID="sidebar-bots-new"
          accessibilityRole="button"
          accessibilityLabel="New Bot"
          onPress={onNewBot}
          style={styles.sidebarPlus}
        >
          <Icon accessible={false} name="add" size={16} color={colors.fgMuted} />
        </Pressable>
      </View>

      {open && (
        <View className="gap-0.5 px-2">
          {rows.length === 0 && status !== "ready" ? (
            <BotsListNotice compact status={status} onRetry={onRetry} />
          ) : rows.length === 0 ? (
            <Pressable
              testID="sidebar-bots-empty"
              accessibilityRole="button"
              onPress={onNewBot}
              className="h-[34px] flex-row items-center gap-2 rounded-lg px-2.5"
            >
              <Icon accessible={false} name="add" size={14} color={colors.fgSubtle} />
              <Text className="text-body text-fg-subtle">New Bot</Text>
            </Pressable>
          ) : (
            rows.map((row) => {
              const isSelected =
                selected?.environmentId === row.entry.environmentId &&
                selected?.botId === row.entry.bot.id;
              return (
                <Pressable
                  key={row.key}
                  testID={`sidebar-bot-${row.entry.bot.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={[
                    row.entry.bot.name,
                    row.subtitle,
                    unreadLabel(row.entry.bot.unread),
                  ]
                    .filter(Boolean)
                    .join(", ")}
                  onPress={() =>
                    onSelectBot({
                      environmentId: row.entry.environmentId,
                      botId: row.entry.bot.id,
                    })
                  }
                  style={[
                    styles.sidebarRow,
                    isSelected && { backgroundColor: colors.fillSelected ?? colors.accentDim },
                  ]}
                >
                  <BotAvatar
                    seed={row.entry.bot.avatar.seed}
                    tone={row.entry.bot.avatar.tone}
                    size="sm"
                    muted={row.desaturated}
                  />
                  <Text
                    numberOfLines={1}
                    className={`min-w-0 flex-1 text-body ${row.entry.bot.unread ? "font-bold" : "font-medium"} ${
                      row.desaturated ? "text-fg-subtle" : "text-fg"
                    }`}
                  >
                    {row.entry.bot.name}
                  </Text>
                  {row.pendingCount > 0 ? (
                    <View className="min-w-[18px] items-center justify-center rounded-full bg-status-attention px-1.5 py-0.5">
                      <Text className="text-caption font-semibold text-surface-canvas">
                        {row.pendingCount}
                      </Text>
                    </View>
                  ) : (
                    <Text className="text-caption text-fg-subtle">
                      {formatBotRelativeTime(row.entry.bot.lastActivityAt, now)}
                    </Text>
                  )}
                </Pressable>
              );
            })
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  listCard: {
    marginHorizontal: 16,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  sidebarPlus: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 14,
  },
  sidebarRow: {
    height: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
});
