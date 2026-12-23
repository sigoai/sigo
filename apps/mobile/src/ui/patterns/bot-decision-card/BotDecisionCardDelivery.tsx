// Bot DecisionCard delivery evidence: summary, acceptance criteria, checks, media, preview, and changed files.
import type { BotDecisionCardView } from "@sigo/bots/contract";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Button } from "../../primitives/button/Button.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { botDecisionCardStyles as styles } from "./BotDecisionCard.styles.ts";

export function DeliveryEvidence({
  card,
  isStale,
  disabled,
  previewBusy,
  onOpenPreview,
  onWakePreview,
  onOpenFileDiff,
  onOpenMedia,
  testPrefix,
}: {
  readonly card: Extract<BotDecisionCardView, { readonly kind: "delivery" }>;
  readonly isStale: boolean;
  readonly disabled: boolean;
  readonly previewBusy: boolean;
  readonly onOpenPreview?: (() => void) | undefined;
  readonly onWakePreview?: (() => void) | undefined;
  readonly onOpenFileDiff?: ((filePath?: string) => void) | undefined;
  readonly onOpenMedia?: ((mediaId: string) => void) | undefined;
  readonly testPrefix: string;
}) {
  const colors = useThemeColors();
  const totalFiles = card.payload.totalFiles ?? card.payload.files?.length ?? 0;
  const visibleFiles = card.payload.files?.slice(0, 3) ?? [];
  const hiddenCount = Math.max(0, totalFiles - visibleFiles.length);
  const verifiedCount = card.payload.criteria.filter((item) => item.status === "verified").length;

  return (
    <View className="gap-3">
      {card.payload.summary.length > 0 && (
        <View className="gap-1.5">
          {card.payload.summary.map((line) => (
            <View key={line} className="flex-row items-start gap-2">
              <View className="mt-2 h-1.5 w-1.5 rounded-full bg-fg-subtle" />
              <Text className="flex-1 text-body text-fg">{line}</Text>
            </View>
          ))}
        </View>
      )}

      {card.payload.criteria.length > 0 && (
        <View className="gap-1.5">
          <Text className="text-label font-semibold text-fg-muted">
            {`Acceptance criteria · ${verifiedCount} / ${card.payload.criteria.length} verified`}
          </Text>
          {card.payload.criteria.map((criterion) => (
            <View key={criterion.id} className="flex-row items-start gap-2">
              <Icon
                accessible={false}
                name={
                  criterion.status === "verified"
                    ? "checkmark-circle"
                    : criterion.status === "failed"
                      ? "warning-outline"
                      : "ellipse-outline"
                }
                size={15}
                color={
                  criterion.status === "verified"
                    ? colors.statusDone
                    : criterion.status === "failed"
                      ? colors.danger
                      : colors.fgSubtle
                }
              />
              <Text className="flex-1 text-body text-fg">{criterion.text}</Text>
              {criterion.note !== undefined && (
                <Text className="text-label text-fg-subtle">{criterion.note}</Text>
              )}
            </View>
          ))}
        </View>
      )}

      {card.payload.checks.length > 0 && (
        <View className="flex-row flex-wrap gap-1.5">
          {card.payload.checks.map((check) => (
            <View
              key={check}
              className="flex-row items-center gap-1.5 rounded-full bg-fill-chip px-2.5 py-1"
            >
              <View
                className={`h-1.5 w-1.5 rounded-full ${isStale ? "bg-fg-subtle" : "bg-status-done"}`}
              />
              <Text className="text-label text-fg-muted">{check}</Text>
            </View>
          ))}
        </View>
      )}

      {card.payload.media !== undefined && card.payload.media.length > 0 && (
        <View className="flex-row gap-2">
          {card.payload.media.slice(0, 3).map((item) => (
            <Pressable
              key={item.id}
              testID={`${testPrefix}-media-${item.id}`}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              onPress={() => onOpenMedia?.(item.id)}
              className="min-w-0 flex-1 gap-1"
            >
              <View className="h-[68px] items-center justify-center rounded-lg border border-line-hair bg-surface-card-dim">
                <Icon
                  accessible={false}
                  name={item.kind === "recording" ? "play" : "browsers-outline"}
                  size={18}
                  color={colors.fgMuted}
                />
              </View>
              <Text numberOfLines={1} className="text-caption text-fg-subtle">
                {item.label}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      {card.payload.previewState !== undefined && (
        <View
          testID={`${testPrefix}-preview`}
          className="flex-row items-center gap-2.5 rounded-xl border border-line-hair bg-surface-card-dim px-3 py-2.5"
        >
          <Icon
            accessible={false}
            name={
              card.payload.previewState === "asleep"
                ? "moon-outline"
                : card.payload.previewState === "unavailable"
                  ? "ban-outline"
                  : "lock-closed-outline"
            }
            size={16}
            color={colors.fgMuted}
          />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text numberOfLines={1} className="text-body font-semibold text-fg">
              {card.payload.previewState === "unavailable"
                ? "Not previewable"
                : card.payload.previewState === "asleep"
                  ? "Preview asleep"
                  : (card.payload.previewTitle ?? "Live preview")}
            </Text>
            <Text className="text-label text-fg-subtle">
              {card.payload.previewNote ??
                (card.payload.previewState === "unavailable"
                  ? "No web preview available for this change"
                  : card.payload.previewState === "asleep"
                    ? "Computer idle; wakes on demand"
                    : "End-to-end encrypted, opens only on your trusted devices")}
            </Text>
          </View>
          {card.payload.previewState === "ready" && (
            <Button
              size="small"
              variant="secondary"
              disabled={disabled || previewBusy}
              testID={`${testPrefix}-open-preview`}
              onPress={() => onOpenPreview?.()}
            >
              {previewBusy ? "Opening…" : "Open preview"}
            </Button>
          )}
          {card.payload.previewState === "asleep" && (
            <Button
              size="small"
              variant="secondary"
              disabled={disabled || previewBusy}
              testID={`${testPrefix}-wake-preview`}
              onPress={() => (onWakePreview ?? onOpenPreview)?.()}
            >
              {previewBusy ? "Waking…" : "Wake and preview"}
            </Button>
          )}
        </View>
      )}

      {visibleFiles.length > 0 && (
        <View className="gap-1.5">
          <Text className="text-label font-semibold text-fg-muted">
            {`Changes · ${totalFiles} ${totalFiles === 1 ? "file" : "files"}`}
          </Text>
          <View className="overflow-hidden rounded-xl border border-line-hair bg-surface-card-dim">
            {visibleFiles.map((file, index) => (
              <Pressable
                key={file.path}
                testID={`${testPrefix}-file-${index}`}
                accessibilityRole="button"
                accessibilityLabel={`Inspect diff for ${file.path}`}
                onPress={() => onOpenFileDiff?.(file.path)}
                style={[
                  styles.fileRow,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: colors.lineHair,
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  className="min-w-0 flex-1 font-mono text-caption text-fg-muted"
                >
                  {file.path}
                </Text>
                {file.binary ? (
                  <Text className="font-mono text-caption text-fg-subtle">binary</Text>
                ) : (
                  <View className="flex-row items-center gap-1.5">
                    <Text className="font-mono text-caption text-fg-diff-added">{`+${file.add}`}</Text>
                    <Text className="font-mono text-caption text-fg-diff-removed">{`−${file.del}`}</Text>
                  </View>
                )}
              </Pressable>
            ))}
          </View>
          {hiddenCount > 0 && (
            <Pressable
              testID={`${testPrefix}-changes-more`}
              accessibilityRole="button"
              onPress={() => onOpenFileDiff?.(undefined)}
              style={styles.linkButton}
            >
              <Text className="text-label font-medium text-accent underline">
                {`${hiddenCount} more ${hiddenCount === 1 ? "file" : "files"}`}
              </Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}
