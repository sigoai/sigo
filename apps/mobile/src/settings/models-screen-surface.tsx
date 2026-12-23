import type { ByokProviderId, CliSubscriptionKind } from "@sigo/model-access/contract";
import {
  MODELS_PAGE_QUICK_PICKS,
  READINESS_DOT_CLASSES,
  type AddProviderMarkId,
  type ModelsPageQuickPick,
  type ReadinessTone,
} from "@sigo/model-access/headless";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { ProviderMarkIcon, ProviderMarkTile } from "../bots/add-provider/index.ts";
import { openLink } from "../platform/open-link.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { FormScrollView, Icon } from "../ui/index.ts";

export interface ModelsProviderRowAction {
  readonly kind: "sign_in" | "replace_key" | "add_credit";
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly primary: boolean;
  readonly url?: string | undefined;
}

export interface ModelsProviderRowView {
  readonly id: string;
  readonly kind: "coding_plan" | "api_key";
  readonly markId: AddProviderMarkId;
  readonly name: string;
  readonly kindLabel: "Plan" | "Key";
  readonly statusLabel: string;
  readonly tone: ReadinessTone;
  readonly action?: ModelsProviderRowAction | undefined;
  readonly credentialId?: string | undefined;
  readonly providerId?: ByokProviderId | undefined;
  readonly codingPlan?: CliSubscriptionKind | undefined;
}

export interface ModelsComputerSectionView {
  readonly environmentId: string;
  readonly displayName: string;
  readonly online: boolean;
  readonly rows: readonly ModelsProviderRowView[];
  readonly bareMessage: string;
}

export interface ModelsScreenSurfaceProps {
  readonly isEmpty: boolean;
  readonly computers: readonly ModelsComputerSectionView[];
  readonly loading?: boolean | undefined;
  readonly errorMessage?: string | undefined;
  /** Render the iOS preview navigation bar and large `Models` title (used in Mobile Gallery conformance captures). */
  readonly showPreviewHeader?: boolean | undefined;
  readonly scrollProps?: Record<string, unknown> | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onOpenAddProvider: (environmentId?: string) => void;
  readonly onQuickPick: (pick: ModelsPageQuickPick) => void;
  readonly onSelectRow: (environmentId: string, row: ModelsProviderRowView) => void;
  readonly onRowAction: (
    environmentId: string,
    row: ModelsProviderRowView,
    action: ModelsProviderRowAction,
  ) => void;
}

function statusTextClass(tone: ReadinessTone): string {
  if (tone === "danger") return "text-danger";
  if (tone === "attention") return "text-status-attention";
  return "text-fg-muted";
}

/**
 * Pure presentation surface of `IOSModels` (`Settings › Models`, ADR-0070 / Decision 0132).
 * Rendered inside the live Settings push stack and standalone in Mobile Gallery for visual conformance.
 */
export function ModelsScreenSurface({
  isEmpty,
  computers,
  loading = false,
  errorMessage,
  showPreviewHeader = false,
  scrollProps,
  onRetry,
  onOpenAddProvider,
  onQuickPick,
  onSelectRow,
  onRowAction,
}: ModelsScreenSurfaceProps) {
  const colors = useThemeColors();
  const ScrollContainer = showPreviewHeader ? ScrollView : FormScrollView;

  return (
    <View testID="settings-models" style={styles.screen} className="bg-surface-grouped">
      {showPreviewHeader && (
        <View style={styles.previewHeader} className="flex-row items-center px-4">
          <View
            style={[
              styles.backPill,
              {
                borderColor: colors.lineGlass,
              },
            ]}
            className="flex-row items-center gap-0.5 rounded-full bg-surface-glass"
          >
            <Icon accessible={false} name="chevron-back" size={18} color={colors.fg} />
            <Text className="text-title text-fg">Settings</Text>
          </View>
        </View>
      )}

      <ScrollContainer
        style={styles.screen}
        className="bg-surface-grouped"
        contentContainerStyle={
          showPreviewHeader ? styles.previewScrollContent : styles.liveScrollContent
        }
        {...scrollProps}
      >
        {showPreviewHeader && (
          <Text accessibilityRole="header" className="px-1 text-display font-bold text-fg">
            Models
          </Text>
        )}

        <Text className="mb-2 px-1 text-body text-fg-muted">
          Bots think with a coding plan or your own API key. Keys stay encrypted on the computer you
          add them to. Sigo doesn’t sell model usage.
        </Text>

        {loading && (
          <View testID="models-loading" className="rounded-grouped bg-surface-card px-4 py-3.5">
            <Text className="text-body text-fg-muted">Checking connected models…</Text>
          </View>
        )}

        {!loading && errorMessage && (
          <View
            testID="models-load-error"
            accessibilityRole="alert"
            className="flex-row items-center justify-between gap-3 rounded-grouped bg-surface-card px-4 py-3.5"
          >
            <Text className="min-w-0 flex-1 text-body text-fg-muted">{errorMessage}</Text>
            {onRetry && (
              <Pressable
                testID="models-retry"
                accessibilityRole="button"
                accessibilityLabel="Try again"
                onPress={onRetry}
                style={styles.smallPill}
                className="items-center justify-center rounded-full bg-fill-key px-3"
              >
                <Text className="text-keycap font-semibold text-fg">Try again</Text>
              </Pressable>
            )}
          </View>
        )}

        {!loading && !errorMessage && isEmpty && (
          <View
            testID="models-empty-state"
            className="px-4.5 items-center gap-3 rounded-grouped bg-surface-card py-6"
          >
            <Text className="text-center text-title-lg font-bold text-fg">
              Connect a model so your Bots can answer
            </Text>
            <Text className="text-center text-body text-fg-muted">
              Sign in to Claude Code or Codex if you have a plan, or paste an API key. It takes
              under a minute.
            </Text>
            <View className="flex-row flex-wrap justify-center gap-2">
              {MODELS_PAGE_QUICK_PICKS.map((pick) => (
                <Pressable
                  key={`${pick.kind}:${pick.id}`}
                  testID={`models-quick-pick-${pick.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={pick.label}
                  onPress={() => onQuickPick(pick)}
                  style={styles.quickChip}
                  className="flex-row items-center gap-2 rounded-full bg-fill-key px-3"
                >
                  <ProviderMarkIcon markId={pick.markId} size={14} />
                  <Text className="text-keycap font-medium text-fg">{pick.label}</Text>
                </Pressable>
              ))}
            </View>
            <Pressable
              testID="models-empty-add-provider"
              accessibilityRole="button"
              accessibilityLabel="Add provider"
              onPress={() => onOpenAddProvider()}
              style={styles.primaryButton}
              className="w-full items-center justify-center rounded-full bg-accent"
            >
              <Text className="text-title font-semibold text-fg-on-accent">Add provider</Text>
            </Pressable>
          </View>
        )}

        {!loading &&
          !errorMessage &&
          !isEmpty &&
          computers.map((computer) => (
            <View
              key={computer.environmentId}
              testID={`models-computer-${computer.environmentId}`}
              className="gap-1.5"
            >
              <View className="flex-row items-center gap-2 px-1 pt-2.5">
                <View
                  style={
                    computer.online
                      ? styles.onlineDot
                      : [styles.offlineDot, { borderColor: colors.fgSubtle }]
                  }
                  className={computer.online ? "rounded-full bg-status-done" : "rounded-full"}
                />
                <Text
                  accessibilityRole="header"
                  numberOfLines={1}
                  className="min-w-0 flex-1 text-label font-semibold text-fg-muted"
                >
                  {computer.displayName}
                </Text>
              </View>

              <View className="overflow-hidden rounded-grouped bg-surface-card">
                {computer.rows.map((row, index) => {
                  const rowAction = row.action;
                  const rowPressable = row.kind === "api_key" && row.credentialId !== undefined;
                  return (
                    <View
                      key={row.id}
                      testID={`models-row-${row.id}`}
                      style={[
                        styles.providerRow,
                        index > 0 && {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: colors.lineHair,
                        },
                      ]}
                    >
                      <Pressable
                        testID={`models-row-trigger-${row.id}`}
                        accessibilityRole={rowPressable ? "button" : undefined}
                        accessibilityLabel={`${row.name}, ${row.kindLabel}, ${row.statusLabel}`}
                        disabled={!rowPressable}
                        onPress={() => onSelectRow(computer.environmentId, row)}
                        className="min-w-0 flex-1 flex-row items-center gap-3"
                      >
                        <ProviderMarkTile markId={row.markId} label={row.name} decorative />
                        <View className="min-w-0 flex-1">
                          <View className="flex-row items-center gap-1.5">
                            <Text numberOfLines={1} className="shrink text-title text-fg">
                              {row.name}
                            </Text>
                            <View
                              style={styles.kindTag}
                              className="items-center justify-center rounded-full bg-fill-key px-1.5"
                            >
                              <Text className="text-caption-sm font-semibold text-fg-muted">
                                {row.kindLabel}
                              </Text>
                            </View>
                          </View>
                          <View className="flex-row items-center gap-1.5">
                            <View
                              className={`size-2 shrink-0 rounded-full ${READINESS_DOT_CLASSES[row.tone]}`}
                            />
                            <Text
                              numberOfLines={1}
                              className={`min-w-0 flex-1 text-label ${statusTextClass(row.tone)}`}
                            >
                              {row.statusLabel}
                            </Text>
                          </View>
                        </View>
                      </Pressable>

                      {rowAction && (
                        <Pressable
                          testID={`models-row-action-${row.id}`}
                          accessibilityRole={rowAction.kind === "add_credit" ? "link" : "button"}
                          accessibilityLabel={rowAction.accessibilityLabel}
                          onPress={() => {
                            if (rowAction.kind === "add_credit" && rowAction.url) {
                              void openLink(rowAction.url);
                              return;
                            }
                            onRowAction(computer.environmentId, row, rowAction);
                          }}
                          style={styles.smallPill}
                          className={`items-center justify-center rounded-full px-3 ${rowAction.primary ? "bg-accent" : "bg-fill-key"}`}
                        >
                          <Text
                            className={`text-keycap font-semibold ${rowAction.primary ? "text-fg-on-accent" : "text-fg"}`}
                          >
                            {rowAction.label}
                          </Text>
                        </Pressable>
                      )}

                      {rowPressable && (
                        <Icon
                          accessible={false}
                          name="chevron-forward"
                          size={13}
                          color={colors.fgSubtle}
                        />
                      )}
                    </View>
                  );
                })}

                {computer.rows.length === 0 && (
                  <Text className="px-4 py-3.5 text-body text-fg-muted">
                    {computer.bareMessage}
                  </Text>
                )}

                {computer.online && (
                  <Pressable
                    testID={`models-add-provider-${computer.environmentId}`}
                    accessibilityRole="button"
                    accessibilityLabel={`Add provider on ${computer.displayName}`}
                    onPress={() => onOpenAddProvider(computer.environmentId)}
                    style={[
                      styles.addRow,
                      {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.lineHair,
                      },
                    ]}
                  >
                    <Icon accessible={false} name="add" size={18} color={colors.accent} />
                    <Text className="text-title text-accent">Add provider</Text>
                  </Pressable>
                )}
              </View>
            </View>
          ))}
      </ScrollContainer>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  previewHeader: {
    marginTop: 54,
    height: 52,
  },
  backPill: {
    height: 44,
    paddingLeft: 10,
    paddingRight: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  previewScrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 34,
    gap: 8,
  },
  liveScrollContent: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 34,
    gap: 8,
  },
  quickChip: {
    height: 34,
  },
  primaryButton: {
    height: 50,
  },
  onlineDot: {
    width: 8,
    height: 8,
    flexShrink: 0,
  },
  offlineDot: {
    width: 8,
    height: 8,
    flexShrink: 0,
    borderWidth: 1.5,
  },
  providerRow: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  kindTag: {
    height: 18,
    flexShrink: 0,
  },
  smallPill: {
    height: 30,
    flexShrink: 0,
  },
  addRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
  },
});
