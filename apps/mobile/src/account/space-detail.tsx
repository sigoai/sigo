import type { ComputerSpace, LayoutView } from "@sigo/layout/client";
import { nodeTerminals } from "@sigo/layout/contract";
import { tabLabel, type TerminalDirectory, type TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import type {
  ComputerConnectionBanner,
  SpaceMachineIssue,
} from "../environment/connection-scope.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import type { PageHeader } from "../page-header/page-header.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Callout, EmptyState, Icon, SkeletonList, Spinner } from "../ui/index.ts";
import { buildPaneStatusLookup, countLayoutPanes, tabUrgencyStatus } from "./pane-geometry.ts";
import { LivePaneMap, PaneStatusDot } from "./pane-map.tsx";
import { SpacesScrollView } from "./spaces-scroll.tsx";

// Mobile Space detail (IOSSpaceDetail, decision 0061):
// - Native pinned navigation bar with Space title, branch · computer subtitle, and More menu
// - Horizontal tab chips with highest-urgency status dot and pane count
// - Selected tab drawn in its real split geometry with live terminal thumbnails and Needs you outline
// - Dashed `+ Terminal` action that appends a pane to the selected tab across all devices

const EMPTY_PREVIEWS: Readonly<Record<string, string>> = {};
const EMPTY_INBOXES: readonly ComputerInbox[] = [];

/** Ticking clock (30s) for live pane duration footers (`Waiting for reply · 4m`) without importing InboxScreen. */
function useSpaceClock(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function SpaceHeaderTitle({
  title,
  subtitle,
}: {
  readonly title: string;
  readonly subtitle?: string | undefined;
}) {
  return (
    <View style={styles.barTitles}>
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        className="text-title font-semibold text-fg"
      >
        {title}
      </Text>
      {subtitle !== undefined && subtitle.length > 0 && (
        <Text numberOfLines={1} className="text-caption text-fg-subtle">
          {subtitle}
        </Text>
      )}
    </View>
  );
}

/** Native navigation bar description for pushed IOSSpaceDetail screens (decision 0126 & 0061). */
export function spaceDetailPageHeader({
  title,
  subtitle,
  right,
  scrolled = false,
}: {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly right?: PageHeader["right"];
  readonly scrolled?: boolean;
}): PageHeader {
  return {
    title,
    titleMode: "standard",
    backTitle: "Spaces",
    contentBehindBar: false,
    titleView: (
      <View style={styles.barTitleBox}>
        <SpaceHeaderTitle title={title} subtitle={subtitle} />
      </View>
    ),
    ...(right !== undefined && right.length > 0 && { right }),
    scrolled,
  };
}

export function SpaceDetail({
  space,
  computerName,
  directory,
  layout,
  inboxes = EMPTY_INBOXES,
  previews = EMPTY_PREVIEWS,
  loading,
  failed,
  banner,
  retryConnection,
  offlineSnapshot = false,
  machineIssue,
  active,
  selectedTabId,
  onSelectTab,
  creatingTerminal = false,
  createError,
  onAddTerminal,
  showInlineHeader = false,
  onRetry,
  onBack,
  onOpenTerminal,
}: {
  readonly space: ComputerSpace;
  readonly computerName?: string | undefined;
  readonly directory: TerminalDirectory;
  readonly layout: LayoutView | undefined;
  readonly inboxes?: readonly ComputerInbox[] | undefined;
  readonly previews?: Readonly<Record<string, string>> | undefined;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly banner?: ComputerConnectionBanner | undefined;
  readonly offlineSnapshot?: boolean;
  readonly retryConnection?: (() => void) | undefined;
  readonly machineIssue?: SpaceMachineIssue | undefined;
  /** True when visible and foregrounded; controls Android hardware back when embedded. */
  readonly active: boolean;
  readonly selectedTabId?: string | undefined;
  readonly onSelectTab?: ((tabId: string) => void) | undefined;
  readonly creatingTerminal?: boolean;
  readonly createError?: string | undefined;
  /** Appends a new terminal pane to the currently selected tab (decision 0061). */
  readonly onAddTerminal?: ((tabId: string) => void) | undefined;
  /** Show inline back + header when embedded outside a native detail stack. */
  readonly showInlineHeader?: boolean;
  readonly onRetry: () => void;
  readonly onBack?: (() => void) | undefined;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
}) {
  const colors = useThemeColors();
  const { height: windowHeight } = useWindowDimensions();
  const now = useSpaceClock();
  const [internalTabId, setInternalTabId] = useState<string | undefined>(undefined);

  const rawSpace = layout?.value?.spaces.find(({ id }) => id === space.spaceId);
  const rawTabs = rawSpace?.tabs ?? [];
  const coreTerminals =
    directory.cores.find(({ coreId }) => coreId === space.coreId)?.terminals ?? [];
  const lookup = buildPaneStatusLookup(inboxes);

  const requestedTabId = selectedTabId ?? internalTabId;
  const currentTab = rawTabs.find((candidate) => candidate.id === requestedTabId) ?? rawTabs[0];
  const activeTabId = currentTab?.id;

  function chooseTab(tabId: string) {
    setInternalTabId(tabId);
    onSelectTab?.(tabId);
  }

  // Only intercept Android hardware back when embedded inside a tab (pushed screens use stack back).
  useEffect(() => {
    if (!active || !showInlineHeader || !onBack) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      onBack();
      return true;
    });
    return () => subscription.remove();
  }, [active, showInlineHeader, onBack]);

  const branch = space.repository?.branch;
  const hostName = computerName ?? directory.name;
  const subtitle = [space.machine?.name, branch, hostName].filter(Boolean).join(" · ");
  const paneMapHeight = Math.max(320, Math.min(460, Math.round(windowHeight * 0.5)));

  const currentTabName = currentTab
    ? tabLabel({ name: currentTab.name, panes: nodeTerminals(currentTab.root) }, coreTerminals)
    : "";
  const currentPaneCount = currentTab ? countLayoutPanes(currentTab.root) : 0;
  const mapLabel = currentTab
    ? `${currentTabName}, ${currentPaneCount === 1 ? "1 pane" : `${currentPaneCount} panes`}`
    : `${space.name}, no panes`;

  return (
    <SpacesScrollView
      className="bg-surface-grouped"
      contentContainerClassName="pb-8"
      testID="space-detail"
    >
      {showInlineHeader && (
        <View style={styles.inlineHeader}>
          {onBack && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to Spaces"
              onPress={onBack}
              style={styles.inlineBack}
            >
              <Icon name="chevron-back" size={18} color={colors.accent} />
              <Text className="text-body text-accent">Spaces</Text>
            </Pressable>
          )}
          <View style={styles.inlineTitleGroup}>
            <Text accessibilityRole="header" className="text-title font-semibold text-fg">
              {space.name}
            </Text>
            {subtitle.length > 0 && (
              <Text className="text-caption text-fg-subtle" numberOfLines={1}>
                {subtitle}
              </Text>
            )}
          </View>
        </View>
      )}

      {(offlineSnapshot || banner || machineIssue || failed) && (
        <View style={styles.notices}>
          {offlineSnapshot && (
            <Callout tone="neutral" testID="space-detail-offline-snapshot">
              Showing last known state. This snapshot is not live.
            </Callout>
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
        </View>
      )}

      {loading && !layout && (
        <View style={styles.padded}>
          <SkeletonList
            count={2}
            accessibilityLabel="Loading Space"
            itemClassName="h-[52px] w-full rounded-card"
            className="gap-2.5"
          />
        </View>
      )}

      {rawTabs.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabList}
          accessibilityRole="tablist"
          accessibilityLabel={`Tabs in ${space.name}`}
          testID="space-tab-chips"
        >
          {rawTabs.map((tab) => {
            const selected = tab.id === activeTabId;
            const title = tabLabel(
              { name: tab.name, panes: nodeTerminals(tab.root) },
              coreTerminals,
            );
            const count = countLayoutPanes(tab.root);
            const urgency = tabUrgencyStatus(
              tab.root,
              directory.environmentId,
              space.coreId,
              lookup,
            );
            return (
              <Pressable
                key={tab.id}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={`${title}, ${count === 1 ? "1 pane" : `${count} panes`}`}
                testID={`space-tab-chip-${tab.id}`}
                onPress={() => chooseTab(tab.id)}
                style={({ pressed }) => [
                  styles.tabChip,
                  selected
                    ? {
                        backgroundColor: colors.surfaceCard,
                        borderWidth: 1,
                        borderColor: colors.line,
                      }
                    : { backgroundColor: colors.fillKey },
                  pressed && styles.pressed,
                ]}
              >
                <PaneStatusDot status={urgency} pingKey={`tab:${space.coreId}:${tab.id}`} />
                <Text className="text-body font-semibold text-fg" numberOfLines={1}>
                  {title}
                </Text>
                <Text className="text-body text-fg-subtle">{count}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {currentTab ? (
        <View style={styles.padded}>
          <LivePaneMap
            root={currentTab.root}
            label={mapLabel}
            height={paneMapHeight}
            directory={directory}
            environmentId={directory.environmentId}
            coreId={space.coreId}
            lookup={lookup}
            previews={previews}
            offlineSnapshot={offlineSnapshot}
            now={now}
            onOpenTerminal={onOpenTerminal}
          />
        </View>
      ) : (
        !loading && (
          <View style={styles.padded}>
            <EmptyState
              icon="terminal-outline"
              title="No tabs in this Space"
              text="Tabs opened on your computer will appear here."
            />
          </View>
        )
      )}

      {currentTab && onAddTerminal && (
        <View style={styles.addBlock}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Terminal"
            accessibilityState={{ disabled: creatingTerminal, busy: creatingTerminal }}
            disabled={creatingTerminal}
            testID="space-add-terminal"
            onPress={() => onAddTerminal(currentTab.id)}
            style={({ pressed }) => [
              styles.addButton,
              { borderColor: colors.line },
              (pressed || creatingTerminal) && styles.pressed,
            ]}
          >
            {creatingTerminal ? (
              <>
                <Spinner tone="accent" />
                <Text className="text-title font-semibold text-accent">Adding terminal…</Text>
              </>
            ) : (
              <>
                <Icon accessible={false} name="add" size={18} color={colors.accent} />
                <Text className="text-title font-semibold text-accent">Terminal</Text>
              </>
            )}
          </Pressable>
          <Text className="px-1 text-label text-fg-subtle">
            Adds a pane to this tab on every device. Thumbnails update while this page is open.
          </Text>
          {createError && (
            <Callout tone="destructive" alert testID="space-add-terminal-error">
              {createError}
            </Callout>
          )}
        </View>
      )}
    </SpacesScrollView>
  );
}

const styles = StyleSheet.create({
  barTitles: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  barTitleBox: { maxWidth: 240 },
  inlineHeader: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 4,
    gap: 6,
  },
  inlineBack: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    alignSelf: "flex-start",
  },
  inlineTitleGroup: { gap: 2, paddingHorizontal: 4 },
  notices: { paddingHorizontal: 16, paddingTop: 12, gap: 10 },
  padded: { paddingHorizontal: 16 },
  tabList: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 14,
  },
  tabChip: {
    height: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 14,
    borderRadius: 999,
  },
  addBlock: {
    paddingHorizontal: 16,
    paddingTop: 12,
    gap: 8,
  },
  addButton: {
    height: 52,
    borderRadius: 18,
    borderWidth: 1,
    borderStyle: "dashed",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  pressed: { opacity: 0.65 },
});
