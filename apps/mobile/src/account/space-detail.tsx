import type { ComputerSpace, LayoutView } from "@sigo/layout/client";
import type { TerminalDirectory, TerminalReference } from "@sigo/terminals/contract";
import { useEffect } from "react";
import { BackHandler, Pressable, StyleSheet, Text, View } from "react-native";

import type {
  ComputerConnectionBanner,
  SpaceMachineIssue,
} from "../environment/connection-scope.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import {
  Callout,
  EmptyState,
  Icon,
  SettingsGroup,
  SettingsRow,
  SkeletonList,
} from "../ui/index.ts";
import { spaceTabs, type SpaceTabView } from "./space-views.ts";
import { SpacesScrollView } from "./spaces-scroll.tsx";
import { TerminalTile } from "./terminal-tile.tsx";

// Mobile Space detail (SIGO-201, IOSSpaces): lists the Space's tabs and panes from the shared layout;
// tapping a running pane navigates to the same terminal address as desktop. Mobile only observes and resumes without editing layout.

export function SpaceDetail({
  space,
  directory,
  layout,
  loading,
  failed,
  banner,
  retryConnection,
  machineIssue,
  active,
  onRetry,
  onBack,
  onOpenTerminal,
}: {
  space: ComputerSpace;
  directory: TerminalDirectory;
  layout: LayoutView | undefined;
  loading: boolean;
  failed: boolean;
  /** Environment-level connection or directory sync banner (transport lost, local core unreachable, directory stale). */
  banner?: ComputerConnectionBanner | undefined;
  retryConnection?: (() => void) | undefined;
  /** Machine target failure for this Space's core (affects only this target, not local or other targets). */
  machineIssue?: SpaceMachineIssue | undefined;
  /** Spaces is visible and in the foreground; avoids intercepting Android back when covered by a terminal screen. */
  active: boolean;
  onRetry: () => void;
  onBack: () => void;
  onOpenTerminal: (reference: TerminalReference, title: string, place?: TerminalPlace) => void;
}) {
  const colors = useThemeColors();
  const tabs = spaceTabs(layout, space.spaceId, directory, space.coreId);
  const branch = space.repository?.branch;
  const meta = [space.machine?.name, space.core, branch].filter(Boolean).join(" · ");
  // Android hardware back returns to the Space list instead of exiting the app (reviewer N4).
  useEffect(() => {
    if (!active) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      onBack();
      return true;
    });
    return () => back.remove();
  }, [active, onBack]);
  return (
    <SpacesScrollView
      className="bg-surface-grouped"
      contentContainerClassName="p-4 gap-6"
      testID="space-detail"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back to Spaces"
        onPress={onBack}
        style={styles.back}
      >
        <Icon name="chevron-back" size={17} color={colors.accent} />
        <Text className="text-body text-accent">Spaces</Text>
      </Pressable>
      <View className="flex-row items-center gap-3 px-1">
        <TerminalTile label={space.name} />
        <View className="min-w-0 flex-1">
          <Text accessibilityRole="header" className="text-title font-semibold text-fg">
            {space.name}
          </Text>
          {meta.length > 0 && (
            <Text className="mt-0.5 text-label text-fg-subtle" numberOfLines={1}>
              {meta}
            </Text>
          )}
        </View>
      </View>
      {loading && !layout && (
        <SkeletonList
          count={2}
          accessibilityLabel="Loading Space"
          itemClassName="h-[52px] w-full rounded-card"
          className="gap-2"
        />
      )}
      {banner && (
        <Callout
          tone={banner.tone}
          alert={retryConnection !== undefined || banner.tone === "neutral"}
          icon={banner.detail !== ""}
          {...(retryConnection && { action: { label: "Retry", onPress: retryConnection } })}
          testID={`space-banner-${banner.scope}`}
        >
          {banner.detail ? `${banner.title}. ${banner.detail}` : banner.title}
        </Callout>
      )}
      {machineIssue && (
        <Callout
          tone={machineIssue.state === "identity_mismatch" ? "destructive" : "warning"}
          alert
          testID="space-machine-issue"
        >
          {`${machineIssue.title}. ${machineIssue.detail}`}
        </Callout>
      )}
      {failed &&
        !machineIssue &&
        banner?.scope !== "transport" &&
        banner?.scope !== "local_core" && (
          <Callout
            tone="neutral"
            action={{ label: "Retry", onPress: onRetry }}
            testID="space-retry"
          >
            Could not load layout, reconnecting. The latest layout will appear once restored.
          </Callout>
        )}
      {tabs.map((tab) => (
        <TabSection
          key={tab.id}
          tab={tab}
          directory={directory}
          coreId={space.coreId}
          onOpenTerminal={onOpenTerminal}
        />
      ))}
      {tabs.length === 0 && (
        <EmptyState
          icon="terminal-outline"
          title="No tabs in this Space"
          text="Tabs opened on your computer will appear here."
        />
      )}
    </SpacesScrollView>
  );
}

function TabSection({
  tab,
  directory,
  coreId,
  onOpenTerminal,
}: {
  tab: SpaceTabView;
  directory: TerminalDirectory;
  coreId: string;
  onOpenTerminal: (reference: TerminalReference, title: string, place?: TerminalPlace) => void;
}) {
  // The same terminal can appear in multiple panes within one tab; key by occurrence index instead of array index (reviewer N5).
  const paneOccurrences = new Map<string, number>();
  const placeholders = tab.placeholders ?? [];
  return (
    <SettingsGroup caption={tab.name}>
      {tab.panes.length === 0 && placeholders.length === 0 ? (
        <SettingsRow
          label="No panes in this tab"
          sub="Terminals opened on your computer will appear here."
        />
      ) : (
        <>
          {tab.panes.map((pane) => {
            const occurrence = paneOccurrences.get(pane.address) ?? 0;
            paneOccurrences.set(pane.address, occurrence + 1);
            return (
              <SettingsRow
                key={`${pane.address}:${occurrence}`}
                label={pane.label}
                sub={`${pane.address} · ${pane.live ? "Running" : "Not running"}`}
                leading={<TerminalTile label={pane.label} />}
                chevron={pane.live}
                accessibilityRole="button"
                accessibilityState={{ disabled: !pane.live }}
                testID={`space-pane-${pane.address}-${occurrence}`}
                {...(pane.live && {
                  onPress: () =>
                    onOpenTerminal(
                      {
                        environmentId: directory.environmentId,
                        coreId,
                        address: pane.address,
                      },
                      pane.label,
                      pane.place,
                    ),
                })}
              />
            );
          })}
          {placeholders.map((placeholder) => (
            <SettingsRow
              key={`placeholder:${placeholder.id}`}
              label={placeholder.label}
              sub={placeholder.sub}
              leading={<TerminalTile label={placeholder.label} />}
              accessibilityState={{ disabled: true }}
              testID={`space-placeholder-${placeholder.id}`}
            />
          ))}
        </>
      )}
    </SettingsGroup>
  );
}

const styles = StyleSheet.create({
  back: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 4 },
});
